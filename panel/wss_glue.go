package main

import "github.com/pdnczone/hashem-panel/panel/internal/wss"

// The WSS carrier lives in internal/wss and asks the panel for these five
// things. Each one is read at call time, so a test that points configDir
// somewhere else is seen by the carrier too.
func init() {
	wss.SetDeps(wss.Deps{
		ConfigDir: func() string { return configDir },
		LocalRole: func() string { return localStatus().Role },
		PeerIP: func() string {
			st := localStatus()
			peerIP := peerOr(st)
			if peerIP == "" {
				peerIP = st.RemotePub
			}
			if peerIP == "" && st.Gre.PeerIP != "" {
				peerIP = st.Gre.PeerIP
			}
			return peerIP
		},
		TLSCertFile: tlsCertFile,
		TLSKeyFile:  tlsKeyFile,
	})
}
