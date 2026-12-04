// Command forwarder is the browser checks' HTTP proxy: it forwards each
// request unchanged and logs the method, path, Host, Origin, Sec-Fetch-Site,
package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"
)

type entry struct {
	Time         string `json:"time"`
	TimeNS       string `json:"time_ns"`
	Target       string `json:"target"`
	Method       string `json:"method"`
	Path         string `json:"path"`
	Host         string `json:"host"`
	Origin       string `json:"origin,omitempty"`
	SecFetchSite string `json:"sec_fetch_site,omitempty"`
	Status       int    `json:"status"`
	GrantType    string `json:"grant_type,omitempty"`
	Tool         string `json:"tool,omitempty"`
	Error        string `json:"error,omitempty"`
}
type logger struct {
	mu  sync.Mutex
	f   *os.File
	enc *json.Encoder
}

func newLogger(path string) (*logger, error) {
	f, err := os.OpenFile(path, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o644)
	if err != nil {
		return nil, fmt.Errorf("open the log: %w", err)
	}
	return &logger{f: f, enc: json.NewEncoder(f)}, nil
}
func (l *logger) write(e entry) {
	l.mu.Lock()
	defer l.mu.Unlock()
	_ = l.enc.Encode(e)
}
func (l *logger) close() error { return l.f.Close() }

var transport = &http.Transport{Proxy: nil, DisableKeepAlives: true}

func facts(r *http.Request, e *entry) {
	if r.Body == nil || r.Method != http.MethodPost {
		return
	}
	body, err := io.ReadAll(io.LimitReader(r.Body, 1<<20))
	_ = r.Body.Close()
	r.Body = io.NopCloser(bytes.NewReader(body))
	if err != nil {
		return
	}
	path := r.URL.Path
	if path == "/oauth/token" && strings.HasPrefix(r.Header.Get("Content-Type"), "application/x-www-form-urlencoded") {
		if form, err := url.ParseQuery(string(body)); err == nil {
			e.GrantType = form.Get("grant_type")
		}
		return
	}
	if path == "/gateway/mcp" {
		var msg struct {
			Method string `json:"method"`
			Params struct {
				Name string `json:"name"`
			} `json:"params"`
		}
		if json.Unmarshal(body, &msg) == nil && msg.Method == "tools/call" {
			e.Tool = msg.Params.Name
		}
	}
}
func newHandler(log *logger) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		now := time.Now().UTC()
		e := entry{
			Time:         now.Format("2006-01-02T15:04:05.000000000Z07:00"),
			TimeNS:       strconv.FormatInt(now.UnixNano(), 10),
			Method:       r.Method,
			Host:         r.Host,
			Origin:       r.Header.Get("Origin"),
			SecFetchSite: r.Header.Get("Sec-Fetch-Site"),
		}
		if !r.URL.IsAbs() {
			e.Error = "not an absolute-form request: the browser is not using the forwarder as its proxy"
			log.write(e)
			http.Error(w, e.Error, http.StatusBadRequest)
			return
		}
		e.Target = r.URL.Host
		e.Path = r.URL.RequestURI()
		facts(r, &e)
		out := r.Clone(r.Context())
		out.RequestURI = ""
		out.URL = &url.URL{Scheme: r.URL.Scheme, Host: r.URL.Host, Path: r.URL.Path, RawPath: r.URL.RawPath, RawQuery: r.URL.RawQuery}
		out.Host = r.Host
		resp, err := transport.RoundTrip(out)
		if err != nil {
			e.Error = err.Error()
			log.write(e)
			http.Error(w, "the forwarder could not reach lodge", http.StatusBadGateway)
			return
		}
		defer func() { _ = resp.Body.Close() }()
		e.Status = resp.StatusCode
		log.write(e)
		for k, vs := range resp.Header {
			for _, v := range vs {
				w.Header().Add(k, v)
			}
		}
		w.WriteHeader(resp.StatusCode)
		_, _ = io.Copy(w, resp.Body)
	})
}
func main() {
	listen := flag.String("listen", "127.0.0.1:8608", "the address the forwarder listens on, as the browsers' proxy")
	logPath := flag.String("log", "forwarder.jsonl", "the JSON-lines file to write each request to")
	flag.Parse()
	log, err := newLogger(*logPath)
	if err != nil {
		slog.Error("extension-e2e forwarder", "err", err)
		os.Exit(1)
	}
	srv := &http.Server{Addr: *listen, Handler: newHandler(log), ReadHeaderTimeout: 10 * time.Second}
	if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
		log.close()
		slog.Error("extension-e2e forwarder", "err", err)
		os.Exit(1)
	}
	if err := log.close(); err != nil {
		slog.Error("close the log", "err", err)
	}
}
