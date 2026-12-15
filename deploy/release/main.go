package main

import (
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/charmbracelet/x/term"
)

type options struct {
	request
	lang, override         string
	json, plain, yes, help bool
}

func arguments(args []string) (options, bool) {
	var o options
	f := flag.NewFlagSet("linksense-manager", flag.ContinueOnError)
	f.SetOutput(io.Discard)
	var port string
	f.StringVar(&o.override, "lang", os.Getenv("LINKSENSE_CLI_LANGUAGE"), "")
	f.BoolVar(&o.json, "json", false, "")
	f.BoolVar(&o.plain, "plain", false, "")
	f.BoolVar(&o.yes, "yes", false, "")
	f.BoolVar(&o.help, "help", false, "")
	f.BoolVar(&o.help, "h", false, "")
	f.StringVar(&o.Version, "version", "", "")
	f.StringVar(&port, "port", "", "")
	f.StringVar(&o.Manifest, "manifest", "", "")
	err := f.Parse(args)
	o.lang = locale(terminalLocale())
	if o.override != "" {
		o.lang = locale(o.override)
	}
	if err != nil || o.plain && o.json {
		return o, false
	}
	if o.help {
		return o, true
	}
	o.Action, o.Edition = f.Arg(0), f.Arg(1)
	switch o.Action {
	case "":
		if f.NArg() != 0 || o.json || o.plain || o.yes {
			return o, false
		}
	case "plan", "install", "convert", "check-convert":
		if f.NArg() != 2 || !oneOf(o.Edition, "core", "full") {
			return o, false
		}
	case "status", "doctor", "diagnose", "network", "upgrade", "repair", "resume", "start", "stop", "uninstall":
		if f.NArg() != 1 {
			return o, false
		}
	default:
		return o, false
	}
	if oneOf(o.Action, "install", "upgrade", "repair", "convert", "resume", "start", "stop", "uninstall") && !o.yes {
		return o, false
	}
	if oneOf(o.Action, "", "install", "plan", "upgrade", "network") {
		if o.Version == "" {
			o.Version = os.Getenv("LINKSENSE_VERSION")
		}
		if o.Version != "" && (!versionPattern.MatchString(o.Version) || len(o.Version) > 64) {
			return o, false
		}
	} else if o.Version != "" {
		return o, false
	}
	if oneOf(o.Action, "", "install", "plan") {
		if port == "" {
			port = os.Getenv("LINKSENSE_HTTP_PORT")
		}
		var ok bool
		if o.Port, ok = installPort(port); !ok {
			return o, false
		}
		if o.PublicURL, ok = installOrigin(os.Getenv("LINKSENSE_PUBLIC_BASE_URL")); !ok {
			return o, false
		}
	} else if port != "" {
		return o, false
	}
	if o.Manifest != "" && (o.Action != "install" || !digestPattern.MatchString(o.Manifest) || o.Version == "") {
		return o, false
	}
	return o, true
}

func usage(w io.Writer, lang string) {
	fmt.Fprintln(w, translations{"交互式安装与管理", "Interactive installer and manager", "Instalación y gestión interactivas", "Instalação e gerenciamento interativos", "Installation et gestion interactives", "対話式インストールと管理"}.get(lang))
	fmt.Fprintln(w, `  linksense-manager [--lang zh-CN|en-US|es-ES|pt-BR|fr-FR|ja-JP] [--port N] [--version vX.Y.Z]
  linksense-manager [--json|--plain] [--port N] [--version vX.Y.Z] plan core|full
  linksense-manager [--json|--plain] [--port N] [--version vX.Y.Z [--manifest SHA256]] --yes install core|full
  linksense-manager [--json|--plain] status|doctor|diagnose|network
  linksense-manager [--json|--plain] check-convert core|full
  linksense-manager [--json|--plain] --yes convert core|full
  linksense-manager [--json|--plain] [--version vX.Y.Z] --yes upgrade
  linksense-manager [--json|--plain] --yes repair|resume|start|stop|uninstall`)
	fmt.Fprintln(w, translations{"卸载保留数据。网络和转换检查可能下载镜像。", "Uninstall keeps data. Network and conversion checks may download images.", "La desinstalación conserva los datos. Las comprobaciones de red y conversión pueden descargar imágenes.", "A desinstalação preserva os dados. As verificações de rede e conversão podem baixar imagens.", "La désinstallation conserve les données. Les vérifications du réseau et de la conversion peuvent télécharger des images.", "アンインストール後もデータは残ります。ネットワークや切り替えの確認時にイメージを取得する場合があります。"}.get(lang))
}

func runManager(args []string) int {
	o, ok := arguments(args)
	if !ok {
		if o.json {
			_ = writeEvent(json.NewEncoder(os.Stdout), event{Type: "failure", Code: "arguments", Exit: 64})
		} else {
			usage(os.Stderr, o.lang)
		}
		return 64
	}
	if o.help {
		usage(os.Stdout, o.lang)
		return 0
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM, syscall.SIGHUP)
	defer stop()
	if o.Action == "" {
		if !term.IsTerminal(os.Stdin.Fd()) || !term.IsTerminal(os.Stdout.Fd()) || os.Getenv("TERM") == "dumb" {
			usage(os.Stderr, o.lang)
			return 64
		}
		return runUI(ctx, o.override, o.request)
	}
	run := engine(o.lang)
	// A closed consumer must not kill the supervisor and orphan the installer.
	signal.Ignore(syscall.SIGPIPE)
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	encoder := json.NewEncoder(os.Stdout)
	var outputErr error
	code := run(ctx, o.request, func(e event) {
		if outputErr != nil {
			return
		}
		if o.json {
			outputErr = writeEvent(encoder, e)
		} else {
			_, outputErr = fmt.Fprintf(os.Stdout, "[%s] %s\n", (time.Duration(e.Elapsed) * time.Millisecond).Round(time.Second), formatEvent(o.lang, e))
		}
		if outputErr != nil {
			cancel()
		}
	})
	if outputErr != nil && code == 0 {
		return 74
	}
	if !o.json && code == 0 && o.Action == "install" {
		fmt.Fprintln(os.Stdout, uiLabels["address"].get(o.lang), " linksense address")
		fmt.Fprintln(os.Stdout, labels["credential"].get(o.lang))
	}
	return code
}

func main() { os.Exit(runManager(os.Args[1:])) }
