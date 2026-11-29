// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 WittyWilla and contributors

package wittyintegratedfilebrowser

import (
	"runtime"
	"testing"
)

// A folder on another machine is never opened by the page: the server would sign in there. Mixed
// slashes (\/host/share, /\host\share) are the same network path to Windows, and got through.
func TestNetworkPathsAreRefusedHoweverWritten(t *testing.T) {
	for _, p := range []string{`\\nas\share`, `//nas/share`, ` //nas/share`} {
		if !networkPath(p) {
			t.Errorf("%q wasn't seen as another machine's", p)
		}
	}
	if runtime.GOOS == "windows" {
		for _, p := range []string{`\/127.0.0.1/C$`, `/\127.0.0.1\C$`, ` \\nas\share`, `\\?\UNC\nas\share`, `//?/UNC/nas/share`, `\\.\UNC\nas\share`} {
			if !networkPath(p) {
				t.Errorf("%q wasn't seen as another machine's", p)
			}
		}
	}
	for _, p := range []string{`C:\Music`, `/srv/media`, `D:`, `/`} {
		if networkPath(p) {
			t.Errorf("%q was taken for another machine's", p)
		}
	}
}
