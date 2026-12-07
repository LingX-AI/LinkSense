package main

import (
	"bytes"
	"context"
	"crypto/subtle"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"mime"
	"net"
	"net/http"
	"time"
)

const (
	localModelGrantPath     = "/api/v1/desktop/local-model/grant"
	localModelResponsesPath = "/api/v1/desktop/local-model/responses"
	localModelMaxBody       = 16 << 20
	localModelTooLargeCode  = "DESKTOP_CODEX_REQUEST_TOO_LARGE"
)

type localCodexRelay struct {
	server *http.Server
	url    string
	token  string
}

func (d *Desktop) startLocalCodexRelay(ctx context.Context, lease accountLease, computers ...*localCodexComputer) (*localCodexRelay, error) {
	if !d.localCodexAuthorized(lease) {
		return nil, errAccountRequired
	}
	listener, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		return nil, errLocalCodexUnavailable
	}
	host := listener.Addr().String()
	token := base64.RawURLEncoding.EncodeToString(randomLoginBytes())
	relay := &localCodexRelay{url: "http://" + host, token: token}
	var computer *localCodexComputer
	if len(computers) == 1 && computers[0] != nil {
		computer = computers[0]
		computer.endpoint = relay.url + localCodexComputerPath
	}
	relay.server = &http.Server{
		Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.Host == host && r.URL.Path == localCodexComputerPath && computer != nil {
				computer.serve(w, r)
				return
			}
			auth := r.Header.Values("Authorization")
			if r.Host != host || r.Method != http.MethodPost || r.URL.RequestURI() != "/responses" ||
				len(auth) != 1 || subtle.ConstantTimeCompare([]byte(auth[0]), []byte("Bearer "+token)) != 1 ||
				!d.localCodexAuthorized(lease) {
				http.NotFound(w, r)
				return
			}
			d.relayLocalModelResponse(w, r, lease)
		}),
		BaseContext:       func(net.Listener) context.Context { return ctx },
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       30 * time.Second,
		IdleTimeout:       30 * time.Second,
		MaxHeaderBytes:    16 << 10,
	}
	go func() { _ = relay.server.Serve(listener) }()
	return relay, nil
}

func (r *localCodexRelay) close() {
	_ = r.server.Close()
}

func (d *Desktop) relayLocalModelResponse(w http.ResponseWriter, r *http.Request, lease accountLease) {
	contentType, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type"))
	payload, err := io.ReadAll(http.MaxBytesReader(w, r.Body, localModelMaxBody))
	var sizeErr *http.MaxBytesError
	if errors.As(err, &sizeErr) {
		localModelRelayError(w, http.StatusRequestEntityTooLarge, localModelTooLargeCode)
		return
	}
	var body struct {
		Model string `json:"model"`
	}
	if contentType != "application/json" || err != nil || json.Unmarshal(payload, &body) != nil ||
		!localCodexModelID.MatchString(body.Model) {
		localModelRelayError(w, http.StatusBadRequest, "VALIDATION_ERROR")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Minute)
	defer cancel()
	grant, status, code := d.issueLocalModelGrant(ctx, lease, body.Model)
	if grant == "" {
		localModelRelayError(w, status, code)
		return
	}
	response, err := d.localModelRequest(ctx, lease, localModelResponsesPath, grant, payload)
	if err != nil {
		localModelRelayError(w, http.StatusBadGateway, "NETWORK_UNAVAILABLE")
		return
	}
	defer response.Body.Close()
	if response.StatusCode == http.StatusRequestEntityTooLarge && d.localCodexAuthorized(lease) {
		localModelRelayError(w, http.StatusRequestEntityTooLarge, localModelTooLargeCode)
		return
	}
	mediaType, _, _ := mime.ParseMediaType(response.Header.Get("Content-Type"))
	if !d.localCodexAuthorized(lease) || (mediaType != "application/json" && mediaType != "text/event-stream") {
		localModelRelayError(w, http.StatusBadGateway, "DESKTOP_CODEX_REQUEST_FAILED")
		return
	}
	w.Header().Set("Content-Type", mediaType)
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(response.StatusCode)
	if mediaType == "text/event-stream" {
		_, _ = io.Copy(localModelStreamWriter{w}, response.Body)
		return
	}
	_, _ = io.Copy(w, response.Body)
}

func (d *Desktop) issueLocalModelGrant(ctx context.Context, lease accountLease, model string) (string, int, string) {
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	token, err := d.ensureAccessToken(ctx, lease)
	if err != nil {
		return "", http.StatusUnauthorized, "AUTH_REQUIRED"
	}
	payload, _ := json.Marshal(map[string]string{"model": model})
	response, err := d.localModelRequest(ctx, lease, localModelGrantPath, token, payload)
	if err != nil {
		return "", http.StatusBadGateway, "NETWORK_UNAVAILABLE"
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		code := readAPIErrorCode(response.Body)
		if code == "" {
			code = "DESKTOP_CODEX_REQUEST_FAILED"
		}
		if response.StatusCode < 400 || response.StatusCode > 599 {
			return "", http.StatusBadGateway, code
		}
		return "", response.StatusCode, code
	}
	var envelope struct {
		Success bool `json:"success"`
		Data    struct {
			Token string `json:"token"`
		} `json:"data"`
	}
	if err := json.NewDecoder(io.LimitReader(response.Body, 4096)).Decode(&envelope); err != nil ||
		!envelope.Success || envelope.Data.Token == "" {
		return "", http.StatusBadGateway, "DESKTOP_CODEX_REQUEST_FAILED"
	}
	return envelope.Data.Token, http.StatusOK, ""
}

func (d *Desktop) localModelRequest(
	ctx context.Context, lease accountLease, route, token string, payload []byte,
) (*http.Response, error) {
	session := d.localCodexSession(lease, false)
	if session == nil || ctx.Err() != nil {
		return nil, errAccountRequired
	}
	endpoint := *session.server
	endpoint.Path = route
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint.String(), bytes.NewReader(payload))
	if err != nil {
		return nil, err
	}
	request.Header.Set("Authorization", "Bearer "+token)
	request.Header.Set("Content-Type", "application/json")
	response, err := session.RoundTrip(request)
	if err == nil && response.StatusCode >= 300 && response.StatusCode < 400 {
		response.Body.Close()
		return nil, errors.New("DESKTOP_CODEX_REQUEST_FAILED")
	}
	return response, err
}

type localModelStreamWriter struct{ http.ResponseWriter }

func (writer localModelStreamWriter) Write(chunk []byte) (int, error) {
	n, err := writer.ResponseWriter.Write(chunk)
	if err == nil {
		err = http.NewResponseController(writer.ResponseWriter).Flush()
	}
	return n, err
}

func localModelRelayError(w http.ResponseWriter, status int, code string) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(map[string]any{
		"error": map[string]string{"code": code, "message": code},
	})
}
