package main

import "strings"

// dlMirror is the author's own mirror of GitHub, for servers that cannot
// reach it (often the Iran side): pdnczone.com/dl/<GitHub URL without
// https://> passes the request on to GitHub and caches the answer, so a new
// release is served without anyone uploading it. It is first-party, like
// GitHub itself, so it may also serve checksums.txt and raw files; the
// third-party proxies (ghproxy...) still never do.
const dlMirror = "https://pdnczone.com/dl/"

// mirrorURL is u through the author's mirror, or "" when u is not a
// github.com, api.github.com or raw.githubusercontent.com URL.
func mirrorURL(u string) string {
	for _, p := range []string{"https://github.com/", "https://api.github.com/", "https://raw.githubusercontent.com/"} {
		if strings.HasPrefix(u, p) {
			return dlMirror + strings.TrimPrefix(u, "https://")
		}
	}
	return ""
}

// isMirrorURL: u is on the author's mirror.
func isMirrorURL(u string) bool { return strings.HasPrefix(u, dlMirror) }

// withMirror is u, then u through the author's mirror when there is one.
func withMirror(u string) []string {
	if m := mirrorURL(u); m != "" {
		return []string{u, m}
	}
	return []string{u}
}
