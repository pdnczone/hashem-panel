package main

// A rejected peer call is logged once per caller, path and 10 minutes, with
// the reason and how many were left out. Before, a server whose secret did
// not match (the other panel was set up again, or its tunnel was removed and
// the Peer Link secret renewed) wrote the same line every 20 seconds from the
// rescue poll and every ping, and the line did not say why.

import (
	"fmt"
	"net/http"
	"sync"
	"time"
)

const peerRejectEvery = 10 * time.Minute

type peerRejectEntry struct {
	last   time.Time
	quiet  int // rejections not logged since last
	reason string
}

var (
	peerRejectMu  sync.Mutex
	peerRejects   = map[string]*peerRejectEntry{}
	peerRejectNow = time.Now
)

// peerAuthRejected logs one rejected peer call (event: peer_auth_rejected or
// rescue_peer_auth_rejected) with why, at most once per peerRejectEvery for
// one caller and path.
func peerAuthRejected(event string, r *http.Request, why string) {
	ip := ClientIP(r)
	path := ""
	if r != nil && r.URL != nil {
		path = r.URL.Path
	}
	key := event + "|" + ip + "|" + path
	now := peerRejectNow()
	peerRejectMu.Lock()
	e := peerRejects[key]
	if e != nil && now.Sub(e.last) < peerRejectEvery {
		e.quiet++
		peerRejectMu.Unlock()
		return
	}
	quiet := 0
	if e != nil {
		quiet = e.quiet
	}
	peerRejects[key] = &peerRejectEntry{last: now, reason: why}
	if len(peerRejects) > 512 { // a scanner trying many paths: forget the old ones
		for k, v := range peerRejects {
			if now.Sub(v.last) >= peerRejectEvery {
				delete(peerRejects, k)
			}
		}
	}
	peerRejectMu.Unlock()
	details := fmt.Sprintf("path=%s reason=%q", path, why)
	if quiet > 0 {
		details += fmt.Sprintf(" repeated=%d (not logged in the last %s)", quiet, peerRejectEvery)
	}
	LogSecurityAudit(event, "peer", ip, details)
}

// peerSecretMismatch is the reason for a wrong Peer Link secret.
const peerSecretMismatch = "the secret does not match this server's Peer Link: the other panel holds an old one " +
	"(this server's tunnel to it was removed or set up again, which renews the secret). Put the same secret on both panels (Benchmark tab, Peer Link) or set the tunnel up again"
