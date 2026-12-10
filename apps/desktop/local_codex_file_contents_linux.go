package main

import "os"

func excludeLocalCodexContentInfo(_ os.FileInfo) bool { return false }
