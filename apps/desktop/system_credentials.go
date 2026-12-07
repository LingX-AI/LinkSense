package main

import "github.com/egoist/mygo"

func newDesktopCredentialStore() credentialStore {
	return mygo.Secrets
}
