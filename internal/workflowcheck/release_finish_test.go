package workflowcheck

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"encoding/pem"
	"fmt"
	"go.yaml.in/yaml/v3"
	"maps"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
)

func mustHold(t *testing.T, text string, wants ...string) {
	t.Helper()
	for _, want := range wants {
		if !strings.Contains(text, want) {
			t.Errorf("the text does not hold %q", want)
		}
	}
}

func mustLack(t *testing.T, texts []string, banned ...string) {
	t.Helper()
	for _, text := range texts {
		for _, item := range banned {
			if strings.Contains(text, item) {
				t.Errorf("the text holds %q", item)
			}
		}
	}
}

// fakeBins writes a fake git and curl for the tag, ancestry and release steps.
func fakeBins(t *testing.T, dir string) string {
	t.Helper()
	bins := filepath.Join(dir, "bins")
	if err := os.MkdirAll(bins, 0o755); err != nil {
		t.Fatal(err)
	}
	git := "#!/bin/sh\ncase \"$1 $2\" in\n  \"ls-remote --heads\") [ \"${FAKE_BRANCH}\" = 1 ] && echo refs/heads/v0.3.0; exit 0 ;;\n  \"ls-remote --tags\") [ \"$FAKE_GIT\" = 1 ] && exit 1; [ -n \"$FAKE_TAGS\" ] && printf '%s\\trefs/tags/v0.3.0\\n' \"$FAKE_TAGS\"; [ -n \"$FAKE_PEELED\" ] && printf '%s\\trefs/tags/v0.3.0^{}\\n' \"$FAKE_PEELED\"; exit 0 ;;\n  \"rev-parse HEAD\") echo \"$FAKE_HEAD\"; exit 0 ;;\nesac\ncase \"$1\" in\n  rev-parse) case \"$2\" in *'^{commit}') echo \"$FAKE_TAG_COMMIT\" ;; *) echo \"$FAKE_HEAD\" ;; esac ;;\n  merge-base) exit \"${FAKE_ANCESTOR:-0}\" ;;\nesac\nexit 0\n"
	for name, body := range map[string]string{"git": git, "curl": "#!/bin/sh\nprintf '%s' \"$FAKE_CODE\"\n", "sha256sum": "#!/bin/sh\nexit \"${FAKE_SHA:-0}\"\n", "go": "#!/bin/sh\nexit \"${FAKE_GO:-0}\"\n"} {
		if err := os.WriteFile(filepath.Join(bins, name), []byte(body), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	return bins
}

func TestPendingSigningPublishesNothing(t *testing.T) {
	sign := jobs(t, "release.yml")["sign"]
	if got := get(get(sign, "outputs"), "state"); got == nil || got.Value != "${{ steps.sign.outputs.state }}" {
		t.Fatal("the signing job publishes no state")
	}
	step := stepByName(t, sign, "Sign")
	if got := get(step, "id"); got == nil || got.Value != "sign" {
		t.Fatal("the sign step has no id sign")
	}
	mustHold(t, runOf(t, step), "state=signed", `printf 'state=%s\n'`, `print("pending")`, "- add-on:", "- version:")
	if got := get(stepByName(t, sign, "Upload the signed file"), "if"); got == nil || got.Value != "steps.sign.outputs.state == 'signed'" {
		t.Error("the signed file is uploaded without state signed")
	}
	if got := get(jobs(t, "release.yml")["pipeline"], "if"); got == nil || got.Value != "needs.sign.outputs.state == 'signed'" {
		t.Error("a pending signing can publish")
	}
}

func TestFinishRunsOnlyOnMainWithATag(t *testing.T) {
	dispatch := get(get(workflows(t)["release-finish.yml"], "on"), "workflow_dispatch")
	if dispatch == nil {
		t.Fatal("release-finish.yml has no workflow_dispatch")
	}
	if got := get(get(get(dispatch, "inputs"), "tag"), "required"); got == nil || got.Value != "true" {
		t.Error("release-finish.yml does not require the tag input")
	}
	for _, name := range []string{"build", "fetch", "pipeline"} {
		if got := get(jobs(t, "release-finish.yml")[name], "if"); got == nil || !strings.Contains(got.Value, "refs/heads/main") {
			t.Errorf("the %s job runs off main", name)
		}
	}
	build := jobs(t, "release-finish.yml")["build"]
	mustHold(t, runOf(t, stepByName(t, build, "Check the dispatch and the tag's form")), "refs/heads/main", `^v[0-9]+\.[0-9]+\.[0-9]+$`, `"${TAG#v}"`)
	mustHold(t, runOf(t, stepByName(t, build, "Refuse a branch name, a foreign commit or an existing release")), `git ls-remote --heads origin "$TAG"`, `refs/tags/${TAG}^{commit}`, `merge-base --is-ancestor "$bound" origin/main`, "404) : ;;", "200) echo")
	var ref string
	for _, step := range get(build, "steps").Content {
		if with := get(step, "with"); with != nil && get(with, "ref") != nil {
			ref = get(with, "ref").Value
		}
	}
	if ref != "refs/tags/${{ inputs.tag }}" {
		t.Errorf("the build job checks out %q, want the qualified tag", ref)
	}
	refuse := "Refuse a branch name, a foreign commit or an existing release"
	cases := []struct {
		name string
		step string
		env  map[string]string
		ok   bool
	}{
		{"a valid tag on main", "Check the dispatch and the tag's form", map[string]string{"GITHUB_REF": "refs/heads/main", "TAG": "v0.3.0"}, true},
		{"a short tag", "Check the dispatch and the tag's form", map[string]string{"GITHUB_REF": "refs/heads/main", "TAG": "v0.3"}, false},
		{"a branch ref", "Check the dispatch and the tag's form", map[string]string{"GITHUB_REF": "refs/heads/v0.3.0", "TAG": "v0.3.0"}, false},
		{"the tag's commit", refuse, map[string]string{"TAG": "v0.3.0", "FAKE_HEAD": "aa", "FAKE_TAG_COMMIT": "aa", "FAKE_CODE": "404"}, true},
		{"a same-named branch", refuse, map[string]string{"TAG": "v0.3.0", "FAKE_BRANCH": "1", "FAKE_HEAD": "aa", "FAKE_TAG_COMMIT": "aa", "FAKE_CODE": "404"}, false},
		{"a foreign HEAD", refuse, map[string]string{"TAG": "v0.3.0", "FAKE_HEAD": "bb", "FAKE_TAG_COMMIT": "aa", "FAKE_CODE": "404"}, false},
		{"a commit off main", refuse, map[string]string{"TAG": "v0.3.0", "FAKE_HEAD": "aa", "FAKE_TAG_COMMIT": "aa", "FAKE_ANCESTOR": "1", "FAKE_CODE": "404"}, false},
		{"an existing release", refuse, map[string]string{"TAG": "v0.3.0", "FAKE_HEAD": "aa", "FAKE_TAG_COMMIT": "aa", "FAKE_CODE": "200"}, false},
	}
	for _, test := range cases {
		t.Run(test.name, func(t *testing.T) {
			f := newFixture(t)
			f.env["PATH"] = fakeBins(t, f.dir) + ":" + os.Getenv("PATH")
			f.env["GH_TOKEN"], f.env["GITHUB_REPOSITORY"] = "t", "o/r"
			for name, value := range test.env {
				f.env[name] = value
			}
			if _, err := f.run(runOf(t, stepByName(t, build, test.step))); (err == nil) != test.ok {
				t.Errorf("%s returned %v, want ok=%v", test.name, err, test.ok)
			}
		})
	}
	for name, env := range map[string]map[string]string{
		"a lightweight tag": {"FAKE_TAGS": "aa"},
		"an annotated tag":  {"FAKE_TAGS": "bb", "FAKE_PEELED": "aa"},
		"a moved tag":       {"FAKE_TAGS": "bb"},
		"a missing tag":     {},
		"a lookup error":    {"FAKE_GIT": "1"},
	} {
		t.Run(name, func(t *testing.T) {
			f := newFixture(t)
			f.env["PATH"] = fakeBins(t, f.dir) + ":" + os.Getenv("PATH")
			f.env["TAG"], f.env["SOURCE_SHA"], f.env["FAKE_HEAD"], f.env["GITHUB_REPOSITORY"] = "v0.3.0", "aa", "aa", "o/r"
			for key, value := range env {
				f.env[key] = value
			}
			ok := name == "a lightweight tag" || name == "an annotated tag"
			if _, err := f.run(runOf(t, stepByName(t, jobs(t, "release-pipeline.yml")["package"], "Bind the package build to the tag"))); (err == nil) != ok {
				t.Errorf("%s returned %v, want ok=%v", name, err, ok)
			}
		})
	}
}

func TestFinishSubmitsNothing(t *testing.T) {
	var scripts []string
	for _, job := range jobs(t, "release-finish.yml") {
		scripts = append(scripts, runScripts(job)...)
	}
	mustLack(t, scripts, "web-ext", "addons/upload", "-X POST", "--request POST", " -F ", "curl -F")
	mustHold(t, runOf(t, stepByName(t, jobs(t, "release-finish.yml")["fetch"], "Fetch the signed version")), "versions/${VERSION}/", "sha256sum", `"$actual" = "$digest"`)
}

func TestWorkflowsShareATagGroupAndPublishOnce(t *testing.T) {
	for name, want := range map[string]string{
		"release.yml":        "release-${{ github.ref_name }}",
		"release-finish.yml": "release-${{ inputs.tag }}",
	} {
		concurrency := get(workflows(t)[name], "concurrency")
		if got := get(concurrency, "group"); got == nil || got.Value != want {
			t.Errorf("%s's group is %v, want %q", name, got, want)
		}
		if got := get(concurrency, "cancel-in-progress"); got == nil || got.Value != "false" {
			t.Errorf("%s cancels a run in progress", name)
		}
	}
	release := jobs(t, "release-pipeline.yml")["release"]
	mustHold(t, runOf(t, stepByName(t, release, "Refuse a moved tag or an existing release")), "releases/tags", "404", "200", "exit 1", "the tag moved after the build")
	if !scriptHolds(runScripts(release), "--verify-tag") {
		t.Error("the release job creates a release for a tag that is not there")
	}
	for code, ok := range map[string]bool{"404": true, "200": false, "500": false} {
		f := newFixture(t)
		f.env["PATH"] = fakeBins(t, f.dir) + ":" + os.Getenv("PATH")
		f.env["FAKE_CODE"], f.env["TAG"], f.env["SOURCE_SHA"], f.env["FAKE_TAGS"], f.env["GH_TOKEN"], f.env["GITHUB_REPOSITORY"] = code, "v0.3.0", "aa", "aa", "t", "o/r"
		if _, err := f.run(runOf(t, stepByName(t, release, "Refuse a moved tag or an existing release"))); (err == nil) != ok {
			t.Errorf("the release refusal with %s returned %v", code, err)
		}
	}
}

type fixture struct {
	t         *testing.T
	dir       string
	runner    string
	workspace string
	env       map[string]string
}

func newFixture(t *testing.T) *fixture {
	t.Helper()
	dir := t.TempDir()
	f := &fixture{t: t, dir: dir, runner: filepath.Join(dir, "runner"), workspace: filepath.Join(dir, "workspace"), env: map[string]string{
		"RUNNER_TEMP": filepath.Join(dir, "runner"), "GITHUB_WORKSPACE": filepath.Join(dir, "workspace"),
		"GITHUB_OUTPUT": filepath.Join(dir, "output"), "GITHUB_STEP_SUMMARY": filepath.Join(dir, "summary"),
	}}
	for _, path := range []string{f.runner, f.workspace, filepath.Join(f.workspace, "dist")} {
		if err := os.MkdirAll(path, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	return f
}

func (f *fixture) write(name, body string) {
	f.t.Helper()
	path := filepath.Join(f.dir, name)
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		f.t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(body), 0o644); err != nil {
		f.t.Fatal(err)
	}
}

func (f *fixture) read(name string) string {
	f.t.Helper()
	body, err := os.ReadFile(filepath.Join(f.dir, name))
	if err != nil {
		f.t.Fatal(err)
	}
	return string(body)
}

func (f *fixture) run(script string) (string, error) {
	f.t.Helper()
	cmd := exec.Command("bash", "-c", script)
	cmd.Dir = f.dir
	cmd.Env = os.Environ()
	for name, value := range f.env {
		cmd.Env = append(cmd.Env, name+"="+value)
	}
	out, err := cmd.CombinedOutput()
	return string(out), err
}

func fakeWebExt(t *testing.T, dir string) string {
	t.Helper()
	bin := filepath.Join(dir, "bin")
	if err := os.MkdirAll(bin, 0o755); err != nil {
		t.Fatal(err)
	}
	body := "#!/bin/sh\nprintf '%s\\n' \"$@\" > \"${FAKE_ARGS_FILE}\"\nif [ \"${FAKE_WEB_EXT}\" = signed ]; then\n  mkdir -p dist\n  printf 'signed xpi\\n' > dist/frostmarks-0.3.0.xpi\n  exit 0\nfi\nexit 1\n"
	if err := os.WriteFile(filepath.Join(bin, "node"), []byte(body), 0o755); err != nil {
		t.Fatal(err)
	}
	return bin
}

func versionDetail(channel, version, status, digest, url string) string {
	return versionDetailWith(channel, version, status, digest, url, false)
}

func versionDetailWith(channel, version, status, digest, url string, mozillaSigned any) string {
	file := map[string]any{"id": 2, "status": status, "hash": digest, "url": url}
	if mozillaSigned != nil {
		file["is_mozilla_signed_extension"] = mozillaSigned
	}
	body, err := json.Marshal(map[string]any{"id": 1, "channel": channel, "version": version, "file": file})
	if err != nil {
		panic(err)
	}
	return string(body)
}

func digestOf(body []byte) string {
	sum := sha256.Sum256(body)
	return "sha256:" + hex.EncodeToString(sum[:])
}

// fakeAPI is the fake AMO detail and file host.
type fakeAPI struct {
	server *httptest.Server
	mu     sync.Mutex
	auth   map[string]string
	ca     string
}

func newAPI(t *testing.T, detail func(*http.Request) (int, string), file http.HandlerFunc) *fakeAPI {
	t.Helper()
	api := &fakeAPI{auth: map[string]string{}}
	mux := http.NewServeMux()
	mux.HandleFunc("/api/v5/addons/addon/frostmarks@frostyard.invalid/versions/0.3.0/", func(w http.ResponseWriter, r *http.Request) {
		api.mu.Lock()
		api.auth["detail"] = r.Header.Get("Authorization")
		api.mu.Unlock()
		if detail == nil {
			http.NotFound(w, r)
			return
		}
		code, body := detail(r)
		w.WriteHeader(code)
		fmt.Fprint(w, body)
	})
	mux.HandleFunc("/file.xpi", func(w http.ResponseWriter, r *http.Request) {
		api.mu.Lock()
		api.auth["file"] = r.Header.Get("Authorization")
		api.mu.Unlock()
		if file == nil {
			http.NotFound(w, r)
			return
		}
		file(w, r)
	})
	api.server = httptest.NewTLSServer(mux)
	t.Cleanup(api.server.Close)
	return api
}

// trust adds another server's certificate to curl's bundle, so only the
// origin guard, not TLS, refuses that server.
func (api *fakeAPI) trust(t *testing.T, other *httptest.Server) {
	t.Helper()
	path := filepath.Join(t.TempDir(), "ca.pem")
	var body []byte
	for _, server := range []*httptest.Server{api.server, other} {
		block := &pem.Block{Type: "CERTIFICATE", Bytes: server.Certificate().Raw}
		body = append(body, pem.EncodeToMemory(block)...)
	}
	if err := os.WriteFile(path, body, 0o644); err != nil {
		t.Fatal(err)
	}
	api.ca = path
}

// run runs 1 workflow step against the fake API, and returns its fixture.
func (api *fakeAPI) run(t *testing.T, workflow, job, step, webExt string, env map[string]string) (f *fixture, out string, err error) {
	t.Helper()
	f = newFixture(t)
	ca := api.ca
	if ca == "" {
		ca = filepath.Join(f.runner, "ca.pem")
		block := &pem.Block{Type: "CERTIFICATE", Bytes: api.server.Certificate().Raw}
		if err := os.WriteFile(ca, pem.EncodeToMemory(block), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	f.env["PATH"] = os.Getenv("PATH")
	if webExt != "" {
		f.write("firefox/manifest.json", "{}\n")
		f.write("source/frostmarks-extension-source.tar.gz", "source\n")
		f.write("runner/tools/node_modules/web-ext/bin/web-ext.js", "// stub\n")
		f.env["PATH"] = fakeWebExt(t, f.dir) + ":" + os.Getenv("PATH")
		f.env["FAKE_WEB_EXT"], f.env["FAKE_ARGS_FILE"] = webExt, filepath.Join(f.dir, "args")
	}
	f.env["API"], f.env["CURL_CA_BUNDLE"] = api.server.URL+"/api/v5", ca
	f.env["EXTENSION_ID"], f.env["VERSION"], f.env["TAG"] = "frostmarks@frostyard.invalid", "0.3.0", "v0.3.0"
	f.env["AMO_JWT_ISSUER"], f.env["AMO_JWT_SECRET"] = "issuer", "secret"
	f.env["WEB_EXT_API_KEY"], f.env["WEB_EXT_API_SECRET"] = "issuer", "secret"
	for name, value := range env {
		f.env[name] = value
	}
	out, err = f.run(runOf(t, stepByName(t, jobs(t, workflow)[job], step)))
	return f, out, err
}

func TestSigningEndsPendingOnlyOnAnAwaitingReviewVersion(t *testing.T) {
	mustHold(t, runOf(t, stepByName(t, jobs(t, "release.yml")["sign"], "Sign")), "timeout --signal=TERM 1320", "--timeout 300000", "--approval-timeout 900000", "--max-time 60")
	answer := func(channel, version, status string) func(*http.Request) (int, string) {
		return func(*http.Request) (int, string) {
			return 200, versionDetail(channel, version, status, digestOf([]byte("xpi")), "https://addons.mozilla.org/firefox/downloads/file/1/f.xpi")
		}
	}
	status := func(code int) func(*http.Request) (int, string) {
		return func(*http.Request) (int, string) { return code, "no" }
	}
	cases := []struct {
		name   string
		webExt string
		body   func(*http.Request) (int, string)
		ok     bool
		state  string
	}{
		{name: "awaiting review", webExt: "failed", body: answer("unlisted", "0.3.0", "unreviewed"), ok: true, state: "pending"},
		{name: "signed", webExt: "signed", ok: true, state: "signed"},
		{name: "rejected", webExt: "failed", body: answer("unlisted", "0.3.0", "rejected")},
		{name: "an unknown status", webExt: "failed", body: answer("unlisted", "0.3.0", "disabled")},
		{name: "a listed channel", webExt: "failed", body: answer("listed", "0.3.0", "unreviewed")},
		{name: "another version", webExt: "failed", body: answer("unlisted", "0.3.1", "unreviewed")},
		{name: "a missing version", webExt: "failed", body: status(404)},
		{name: "401", webExt: "failed", body: status(401)},
		{name: "403", webExt: "failed", body: status(403)},
		{name: "signed at the detail boundary", webExt: "failed", body: answer("unlisted", "0.3.0", "public")},
		{name: "malformed JSON", webExt: "failed", body: func(*http.Request) (int, string) { return 200, "{" }},
		{name: "a network error", webExt: "failed"},
	}
	for _, test := range cases {
		t.Run(test.name, func(t *testing.T) {
			api := newAPI(t, test.body, nil)
			if test.body == nil {
				api.server.Close()
			}
			f, out, err := api.run(t, "release.yml", "sign", "Sign", test.webExt, nil)
			switch {
			case test.ok && err != nil:
				t.Fatalf("the step fails: %v\n%s", err, out)
			case !test.ok && err == nil:
				t.Fatalf("the step passes, and it must fail\n%s", out)
			}
			if !test.ok {
				return
			}
			if test.webExt == "failed" {
				api.mu.Lock()
				detail := api.auth["detail"]
				api.mu.Unlock()
				if !strings.HasPrefix(detail, "JWT ") {
					t.Error("the version request carries no JWT")
				}
			}
			if got := f.read("output"); !strings.Contains(got, "state="+test.state) {
				t.Errorf("the state is %q, want %q", got, test.state)
			}
			if test.state == "pending" {
				mustHold(t, f.read("summary"), "frostmarks@frostyard.invalid", "0.3.0")
			}
			if test.state == "signed" {
				mustHold(t, f.read("args"), "\nsign\n", "\n--channel\n", "\nunlisted\n", "\n--no-input\n", "\n--timeout\n", "\n300000\n", "\n--approval-timeout\n", "\n900000\n", "\n--source-dir\n", "\nfirefox\n", "\n--artifacts-dir\n", "\ndist\n", "\n--upload-source-code\n")
			}
		})
	}
}

func TestFinishFetchSendsTheCredentialOnlyToAMO(t *testing.T) {
	body := []byte("signed xpi\n")
	good := digestOf(body)
	serveFile := func(w http.ResponseWriter, r *http.Request) {
		if !strings.HasPrefix(r.Header.Get("Authorization"), "JWT ") {
			http.Error(w, "no JWT", http.StatusForbidden)
			return
		}
		_, _ = w.Write(body)
	}
	same := func(r *http.Request) string { return "https://" + r.Host + "/file.xpi" }
	detail := func(channel, version, status, digest string) func(*http.Request) (int, string) {
		return func(r *http.Request) (int, string) {
			return 200, versionDetail(channel, version, status, digest, same(r))
		}
	}
	cases := []struct {
		name string
		want string
		body func(*http.Request) (int, string)
	}{
		{"a channel mismatch", "", detail("listed", "0.3.0", "public", good)},
		{"a version mismatch", "", detail("unlisted", "0.3.1", "public", good)},
		{"an unsigned file", "", detail("unlisted", "0.3.0", "unreviewed", good)},
		{"a digest mismatch", "", detail("unlisted", "0.3.0", "public", digestOf([]byte("other")))},
		{"a privileged-signed file", "", func(r *http.Request) (int, string) {
			return 200, versionDetailWith("unlisted", "0.3.0", "public", good, same(r), true)
		}},
		{"a look-alike host", "not on Mozilla's own host", func(r *http.Request) (int, string) {
			return 200, versionDetail("unlisted", "0.3.0", "public", good, "https://"+strings.Split(r.Host, ":")[0]+".example/file.xpi")
		}},
		{"a URL with userinfo", "not plain HTTPS", func(r *http.Request) (int, string) {
			return 200, versionDetail("unlisted", "0.3.0", "public", good, "https://u:p@"+r.Host+"/file.xpi")
		}},
		{"another port", "not on Mozilla's own host", func(r *http.Request) (int, string) {
			return 200, versionDetail("unlisted", "0.3.0", "public", good, "https://"+strings.Split(r.Host, ":")[0]+":8443/file.xpi")
		}},
	}
	t.Run("a signed version", func(t *testing.T) {
		api := newAPI(t, detail("unlisted", "0.3.0", "public", good), serveFile)
		f, out, err := api.run(t, "release-finish.yml", "fetch", "Fetch the signed version", "", nil)
		if err != nil {
			t.Fatalf("the step fails: %v\n%s", err, out)
		}
		if got := f.read("workspace/dist/frostmarks-firefox.xpi"); got != string(body) {
			t.Errorf("the downloaded file is %q", got)
		}
		if got := f.read("workspace/dist/frostmarks-firefox.xpi.sha256"); !strings.HasPrefix(got, good[7:]+"  dist/frostmarks-firefox.xpi") {
			t.Errorf("the sidecar holds %q", got)
		}
		api.mu.Lock()
		defer api.mu.Unlock()
		if !strings.HasPrefix(api.auth["detail"], "JWT ") || !strings.HasPrefix(api.auth["file"], "JWT ") {
			t.Errorf("the credential went to %q and %q", api.auth["detail"], api.auth["file"])
		}
	})
	for _, test := range cases {
		t.Run(test.name, func(t *testing.T) {
			api := newAPI(t, test.body, serveFile)
			_, out, err := api.run(t, "release-finish.yml", "fetch", "Fetch the signed version", "", nil)
			if err == nil || (test.want != "" && !strings.Contains(out, test.want)) {
				t.Fatalf("the step is not refused for %q: %v\n%s", test.want, err, out)
			}
		})
	}
	t.Run("a plain HTTP file URL", func(t *testing.T) {
		var plain atomic.Int64
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			plain.Add(1)
			_, _ = w.Write(body)
		}))
		defer server.Close()
		api := newAPI(t, func(*http.Request) (int, string) {
			return 200, versionDetail("unlisted", "0.3.0", "public", good, server.URL+"/file.xpi")
		}, serveFile)
		_, out, err := api.run(t, "release-finish.yml", "fetch", "Fetch the signed version", "", nil)
		if err == nil || !strings.Contains(out, "not plain HTTPS") {
			t.Fatalf("a plain HTTP URL is not refused for its scheme: %v\n%s", err, out)
		}
		if plain.Load() != 0 {
			t.Errorf("the plain HTTP origin is contacted %d times", plain.Load())
		}
	})
	t.Run("a redirect to another origin", func(t *testing.T) {
		var second atomic.Int64
		target := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			second.Add(1)
			_, _ = w.Write(body)
		}))
		defer target.Close()
		api := newAPI(t, detail("unlisted", "0.3.0", "public", good), func(w http.ResponseWriter, r *http.Request) {
			http.Redirect(w, r, target.URL+"/file.xpi", http.StatusFound)
		})
		api.trust(t, target)
		if _, out, err := api.run(t, "release-finish.yml", "fetch", "Fetch the signed version", "", nil); err == nil {
			t.Fatalf("a redirect passes\n%s", out)
		}
		if second.Load() != 0 {
			t.Errorf("the other origin is contacted %d times", second.Load())
		}
	})
	t.Run("a file on another TLS origin", func(t *testing.T) {
		var second atomic.Int64
		target := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			second.Add(1)
			_, _ = w.Write(body)
		}))
		defer target.Close()
		api := newAPI(t, func(*http.Request) (int, string) {
			return 200, versionDetail("unlisted", "0.3.0", "public", good, target.URL+"/file.xpi")
		}, serveFile)
		api.trust(t, target)
		if _, out, err := api.run(t, "release-finish.yml", "fetch", "Fetch the signed version", "", nil); err == nil {
			t.Fatalf("a file on another origin passes\n%s", out)
		}
		if second.Load() != 0 {
			t.Errorf("the other origin is contacted %d times", second.Load())
		}
	})
}

func TestSignedVersionReachesTheSharedPipeline(t *testing.T) {
	levels := map[string]int{"read": 1, "write": 2}
	perms := func(job *yaml.Node) map[string]string {
		out := map[string]string{}
		if node := get(job, "permissions"); node != nil {
			for i := 0; i+1 < len(node.Content); i += 2 {
				out[node.Content[i].Value] = node.Content[i+1].Value
			}
		}
		return out
	}
	narrow := map[string]map[string]string{
		"check":   {"contents": "read", "actions": "read"},
		"package": {"contents": "read"},
		"release": {"contents": "write", "actions": "read", "id-token": "write", "attestations": "write"},
	}
	callee := jobs(t, "release-pipeline.yml")
	for name, want := range narrow {
		if got := perms(callee[name]); !maps.Equal(got, want) {
			t.Errorf("%s's permissions are %v, want %v", name, got, want)
		}
		if get(callee[name], "if") != nil {
			t.Errorf("the shared %s job has an if", name)
		}
	}
	for _, name := range []string{"release.yml", "release-finish.yml"} {
		ceiling := perms(jobs(t, name)["pipeline"])
		for jobName, want := range narrow {
			for key, level := range want {
				if levels[ceiling[key]] < levels[level] {
					t.Errorf("%s's call job grants no %s for %s", name, key, jobName)
				}
			}
		}
	}
	pipeline := jobs(t, "release-finish.yml")["pipeline"]
	if got := get(pipeline, "uses"); got == nil || got.Value != "./.github/workflows/release-pipeline.yml" {
		t.Fatal("the finish workflow does not reach the shared pipeline")
	}
	if got := get(pipeline, "if"); got == nil || got.Value != "github.ref == 'refs/heads/main'" {
		t.Error("the finish pipeline is not gated on main")
	}
	if names := needsOf(t, pipeline); !slices.Equal(names, []string{"build", "fetch"}) {
		t.Errorf("the pipeline job needs %v", names)
	}
	if names := needsOf(t, callee["package"]); !slices.Equal(names, []string{"check"}) {
		t.Errorf("the package job needs %v", names)
	}
	if names := needsOf(t, callee["release"]); !slices.Equal(names, []string{"package"}) {
		t.Errorf("the release job needs %v", names)
	}
	var ref string
	for _, step := range get(callee["package"], "steps").Content {
		if with := get(step, "with"); with != nil && get(with, "ref") != nil {
			ref = get(with, "ref").Value
		}
	}
	if ref != "${{ inputs.source-sha }}" {
		t.Errorf("the package job checks out %q, want the source SHA", ref)
	}
	mustHold(t, runOf(t, stepByName(t, callee["package"], "Bind the package build to the tag")), `git ls-remote --tags origin`, `refs/tags/${TAG}^{}`, `"$SOURCE_SHA"`)
	input := get(get(get(workflows(t)["release-pipeline.yml"], "on"), "workflow_call"), "inputs")
	if got := get(get(input, "source-sha"), "required"); got == nil || got.Value != "true" {
		t.Error("the pipeline does not require source-sha")
	}
	for name, want := range map[string]string{"release.yml": "${{ github.sha }}", "release-finish.yml": "${{ needs.build.outputs.sha }}"} {
		if got := get(get(jobs(t, name)["pipeline"], "with"), "source-sha"); got == nil || got.Value != want {
			t.Errorf("%s passes source-sha %v, want %q", name, got, want)
		}
	}
	for _, jobName := range []string{"check", "package", "release"} {
		for _, step := range get(callee[jobName], "steps").Content {
			if get(step, "if") != nil {
				t.Errorf("a step of the shared %s job has an if", jobName)
			}
		}
	}
	compare := runOf(t, stepByName(t, callee["check"], "Compare the signed archive with the rebuild"))
	for name, test := range map[string]struct {
		sha, goRun string
		ok         bool
	}{
		"a sidecar failure":    {"1", "0", false},
		"a comparator failure": {"0", "1", false},
		"a matching archive":   {"0", "0", true},
	} {
		f := newFixture(t)
		f.write("dist/frostmarks-firefox.xpi", "xpi")
		f.write("dist/frostmarks-firefox.xpi.sha256", "00  dist/frostmarks-firefox.xpi\n")
		f.write("rebuilt/firefox/manifest.json", "{}\n")
		f.env["PATH"] = fakeBins(t, f.dir) + ":" + os.Getenv("PATH")
		f.env["FAKE_SHA"], f.env["FAKE_GO"] = test.sha, test.goRun
		if _, err := f.run(compare); (err == nil) != test.ok {
			t.Errorf("%s returned %v", name, err)
		}
	}
}
