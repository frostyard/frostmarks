package workflowcheck

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"encoding/pem"
	"fmt"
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

func TestOnlyAllowlistedJobsReadTheAMOSecrets(t *testing.T) {
	var readers []string
	for name := range workflows(t) {
		for jobName, job := range jobs(t, name) {
			if !readsAMOSecret(job) {
				continue
			}
			where := name + "/" + jobName
			readers = append(readers, where)
			steps := 0
			for _, step := range get(job, "steps").Content {
				if readsAMOSecret(step) {
					steps++
				}
			}
			if got := checkoutSteps(job); len(got) > 0 {
				t.Errorf("%s reads an AMO secret and checks out code: %v", where, got)
			}
			if get(job, "timeout-minutes") == nil || steps != 1 {
				t.Errorf("%s has no timeout or %d secret-bearing steps, want 1", where, steps)
			}
		}
	}
	slices.Sort(readers)
	if want := []string{"amo-validate.yml/validate", "release-finish.yml/fetch", "release.yml/sign"}; !slices.Equal(readers, want) {
		t.Errorf("the AMO secrets' readers are %v, want %v", readers, want)
	}
	for _, script := range runScripts(jobs(t, "release-finish.yml")["fetch"]) {
		for _, banned := range []string{"web-ext", "unzip", "tar ", "node ", "npm ", "pnpm ", "make ", "go run", "cd dist"} {
			if strings.Contains(script, banned) {
				t.Errorf("the finish fetch job runs artifact content or tooling: %q", banned)
			}
		}
	}
	for name := range workflows(t) {
		for jobName, job := range jobs(t, name) {
			if uses := get(job, "uses"); uses != nil && strings.Contains(uses.Value, "release-pipeline") && get(job, "secrets") != nil {
				t.Errorf("%s/%s passes secrets to the shared release pipeline", name, jobName)
			}
		}
	}
	call := get(get(workflows(t)["release-pipeline.yml"], "on"), "workflow_call")
	if call == nil || get(call, "secrets") != nil {
		t.Error("the shared release pipeline is not a secretless reusable workflow")
	}
}

func TestPendingSigningPublishesNothing(t *testing.T) {
	sign := jobs(t, "release.yml")["sign"]
	if got := get(get(sign, "outputs"), "state"); got == nil || got.Value != "${{ steps.sign.outputs.state }}" {
		t.Fatal("the signing job publishes no state from the sign step")
	}
	step := stepByName(t, sign, "Sign")
	if got := get(step, "id"); got == nil || got.Value != "sign" {
		t.Fatal("the sign step has no id sign")
	}
	for _, want := range []string{"state=signed", `printf 'state=%s\n'`, `print("pending")`, "- add-on:", "- version:"} {
		if !strings.Contains(runOf(t, step), want) {
			t.Errorf("the sign step does not hold %q", want)
		}
	}
	if got := get(stepByName(t, sign, "Upload the signed file"), "if"); got == nil || got.Value != "steps.sign.outputs.state == 'signed'" {
		t.Error("the signed file is uploaded without state signed")
	}
	if got := get(jobs(t, "release.yml")["pipeline"], "if"); got == nil || got.Value != "needs.sign.outputs.state == 'signed'" {
		t.Error("the shared pipeline runs without state signed, so a pending signing can publish")
	}
	for _, name := range []string{"check", "package", "release"} {
		if jobs(t, "release-pipeline.yml")[name] == nil {
			t.Fatalf("release-pipeline.yml has no job %s", name)
		}
	}
}

func TestFinishRunsOnlyOnMainWithATag(t *testing.T) {
	root := workflows(t)["release-finish.yml"]
	dispatch := get(get(root, "on"), "workflow_dispatch")
	if dispatch == nil {
		t.Fatal("release-finish.yml has no workflow_dispatch")
	}
	if got := get(get(get(dispatch, "inputs"), "tag"), "required"); got == nil || got.Value != "true" {
		t.Error("release-finish.yml does not require the tag input")
	}
	for _, name := range []string{"build", "fetch", "pipeline"} {
		job := jobs(t, "release-finish.yml")[name]
		if job == nil {
			t.Fatalf("release-finish.yml has no job %s", name)
		}
		if got := get(job, "if"); got == nil || !strings.Contains(got.Value, "refs/heads/main") {
			t.Errorf("the %s job runs off main", name)
		}
	}
	build := jobs(t, "release-finish.yml")["build"]
	check := runOf(t, stepByName(t, build, "Check the dispatch and the tag's form"))
	for _, want := range []string{"refs/heads/main", `^v[0-9]+\.[0-9]+\.[0-9]+$`, `"${TAG#v}"`} {
		if !strings.Contains(check, want) {
			t.Errorf("the tag check does not hold %q", want)
		}
	}
	refuse := runOf(t, stepByName(t, build, "Refuse a tag that is not on origin/main or already has a release"))
	for _, want := range []string{"git merge-base --is-ancestor", "origin/main", "releases/tags", "404", "exit 1"} {
		if !strings.Contains(refuse, want) {
			t.Errorf("the refusal does not hold %q", want)
		}
	}
	var ref string
	for _, step := range get(build, "steps").Content {
		if with := get(step, "with"); with != nil && get(with, "ref") != nil {
			ref = get(with, "ref").Value
		}
	}
	if ref != "${{ inputs.tag }}" {
		t.Errorf("the build job checks out %q, want the tag input", ref)
	}
	fetch := jobs(t, "release-finish.yml")["fetch"]
	if got := get(get(stepByName(t, fetch, "Fetch the signed version"), "env"), "VERSION"); got == nil || got.Value != "${{ needs.build.outputs.version }}" {
		t.Errorf("the fetch job does not read the tag's version from the build job: %v", got)
	}
	if got := get(get(jobs(t, "release-finish.yml")["pipeline"], "with"), "tag"); got == nil || got.Value != "${{ inputs.tag }}" {
		t.Error("the shared pipeline does not receive the tag")
	}
}

func TestFinishSubmitsNothing(t *testing.T) {
	for jobName, job := range jobs(t, "release-finish.yml") {
		for _, script := range runScripts(job) {
			for _, banned := range []string{"web-ext", "addons/upload", "-X POST", "--request POST", " -F ", "curl -F"} {
				if strings.Contains(script, banned) {
					t.Errorf("release-finish.yml/%s submits or signs something: %q", jobName, banned)
				}
			}
		}
	}
	script := runOf(t, stepByName(t, jobs(t, "release-finish.yml")["fetch"], "Fetch the signed version"))
	for _, want := range []string{"versions/${VERSION}/", "sha256sum", `"$actual" = "$digest"`} {
		if !strings.Contains(script, want) {
			t.Errorf("the fetch step does not hold %q", want)
		}
	}
}

func TestWorkflowsShareATagGroupAndPublishOnce(t *testing.T) {
	for name, want := range map[string]string{
		"release.yml":        "release-${{ github.ref_name }}",
		"release-finish.yml": "release-${{ inputs.tag }}",
	} {
		concurrency := get(workflows(t)[name], "concurrency")
		if got := get(concurrency, "group"); got == nil || got.Value != want {
			t.Errorf("%s's concurrency group is %v, want %q", name, got, want)
		}
		if got := get(concurrency, "cancel-in-progress"); got == nil || got.Value != "false" {
			t.Errorf("%s cancels a run in progress", name)
		}
	}
	release := jobs(t, "release-pipeline.yml")["release"]
	script := runOf(t, stepByName(t, release, "Refuse a tag that already has a release"))
	for _, want := range []string{"releases/tags", "404", "200", "exit 1"} {
		if !strings.Contains(script, want) {
			t.Errorf("the release job does not refuse an existing release: %q", want)
		}
	}
	if !scriptHolds(runScripts(release), "--verify-tag") {
		t.Error("the release job creates a release for a tag that is not there")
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
	f := &fixture{t: t, dir: dir, runner: filepath.Join(dir, "runner"), workspace: filepath.Join(dir, "workspace"), env: map[string]string{}}
	for _, path := range []string{f.runner, f.workspace, filepath.Join(f.workspace, "dist")} {
		if err := os.MkdirAll(path, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	f.env["RUNNER_TEMP"] = f.runner
	f.env["GITHUB_WORKSPACE"] = f.workspace
	f.env["GITHUB_OUTPUT"] = filepath.Join(dir, "output")
	f.env["GITHUB_STEP_SUMMARY"] = filepath.Join(dir, "summary")
	for _, path := range []string{f.env["GITHUB_OUTPUT"], f.env["GITHUB_STEP_SUMMARY"]} {
		if err := os.WriteFile(path, nil, 0o644); err != nil {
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
	body := "#!/bin/sh\nif [ \"${FAKE_WEB_EXT}\" = signed ]; then\n  mkdir -p dist\n  printf 'signed xpi\\n' > dist/frostmarks-0.3.0.xpi\n  exit 0\nfi\nexit 1\n"
	if err := os.WriteFile(filepath.Join(bin, "node"), []byte(body), 0o755); err != nil {
		t.Fatal(err)
	}
	return bin
}

func versionDetail(channel, version, status, digest, url string) string {
	body, err := json.Marshal(map[string]any{
		"id": 1, "channel": channel, "version": version,
		"file": map[string]any{"id": 2, "status": status, "hash": digest, "url": url},
	})
	if err != nil {
		panic(err)
	}
	return string(body)
}

func digestOf(body []byte) string {
	sum := sha256.Sum256(body)
	return "sha256:" + hex.EncodeToString(sum[:])
}

func runSign(t *testing.T, webExt, apiURL string, handler http.HandlerFunc) (f *fixture, out string, err error) {
	t.Helper()
	f = newFixture(t)
	f.write("firefox/manifest.json", "{}\n")
	f.write("source/frostmarks-extension-source.tar.gz", "source\n")
	f.write("runner/tools/node_modules/web-ext/bin/web-ext.js", "// stub\n")
	if handler != nil {
		server := httptest.NewServer(handler)
		t.Cleanup(server.Close)
		apiURL = server.URL + "/api/v5"
	}
	f.env["PATH"] = fakeWebExt(t, f.dir) + ":" + os.Getenv("PATH")
	f.env["FAKE_WEB_EXT"] = webExt
	f.env["WEB_EXT_API_KEY"] = "issuer"
	f.env["WEB_EXT_API_SECRET"] = "secret"
	f.env["EXTENSION_ID"] = "frostmarks@frostyard.invalid"
	f.env["TAG"] = "v0.3.0"
	f.env["API"] = apiURL
	out, err = f.run(runOf(t, stepByName(t, jobs(t, "release.yml")["sign"], "Sign")))
	return f, out, err
}

func TestSigningEndsPendingOnlyOnAnAwaitingReviewVersion(t *testing.T) {
	answer := func(channel, version, status string) http.HandlerFunc {
		body := versionDetail(channel, version, status, digestOf([]byte("xpi")), "https://addons.mozilla.org/firefox/downloads/file/1/f.xpi")
		return func(w http.ResponseWriter, r *http.Request) {
			if !strings.HasPrefix(r.Header.Get("Authorization"), "JWT ") {
				http.Error(w, "the request carries no JWT", http.StatusUnauthorized)
				return
			}
			fmt.Fprint(w, body)
		}
	}
	fail := func(code int) http.HandlerFunc {
		return func(w http.ResponseWriter, r *http.Request) { http.Error(w, "no", code) }
	}
	cases := []struct {
		name, webExt, api string
		body              http.HandlerFunc
		ok                bool
		state             string
	}{
		{name: "awaiting review", webExt: "failed", body: answer("unlisted", "0.3.0", "unreviewed"), ok: true, state: "pending"},
		{name: "signed", webExt: "signed", ok: true, state: "signed"},
		{name: "rejected", webExt: "failed", body: answer("unlisted", "0.3.0", "rejected")},
		{name: "an unknown status", webExt: "failed", body: answer("unlisted", "0.3.0", "disabled")},
		{name: "a missing version", webExt: "failed", body: func(w http.ResponseWriter, r *http.Request) { http.NotFound(w, r) }},
		{name: "401", webExt: "failed", body: fail(http.StatusUnauthorized)},
		{name: "malformed JSON", webExt: "failed", body: func(w http.ResponseWriter, r *http.Request) { fmt.Fprint(w, "{") }},
		{name: "a network error", webExt: "failed", api: "http://127.0.0.1:1/api/v5"},
	}
	for _, test := range cases {
		t.Run(test.name, func(t *testing.T) {
			f, out, err := runSign(t, test.webExt, test.api, test.body)
			switch {
			case test.ok && err != nil:
				t.Fatalf("the step fails: %v\n%s", err, out)
			case !test.ok && err == nil:
				t.Fatalf("the step passes, and it must fail\n%s", out)
			}
			if !test.ok {
				return
			}
			if got := f.read("output"); !strings.Contains(got, "state="+test.state) {
				t.Errorf("the state is %q, want %q", got, test.state)
			}
			if test.state == "pending" {
				for _, want := range []string{"frostmarks@frostyard.invalid", "0.3.0"} {
					if !strings.Contains(f.read("summary"), want) {
						t.Errorf("the pending summary does not name %q", want)
					}
				}
			}
		})
	}
}

type fetchAPI struct {
	server *httptest.Server
	mu     sync.Mutex
	auth   map[string]string
}

func newFetchAPI(t *testing.T, detail func(r *http.Request) string, file http.HandlerFunc) *fetchAPI {
	t.Helper()
	api := &fetchAPI{auth: map[string]string{}}
	mux := http.NewServeMux()
	mux.HandleFunc("/api/v5/addons/addon/frostmarks@frostyard.invalid/versions/0.3.0/", func(w http.ResponseWriter, r *http.Request) {
		api.mu.Lock()
		api.auth["detail"] = r.Header.Get("Authorization")
		api.mu.Unlock()
		fmt.Fprint(w, detail(r))
	})
	mux.HandleFunc("/file.xpi", func(w http.ResponseWriter, r *http.Request) {
		api.mu.Lock()
		api.auth["file"] = r.Header.Get("Authorization")
		api.mu.Unlock()
		file(w, r)
	})
	api.server = httptest.NewTLSServer(mux)
	t.Cleanup(api.server.Close)
	return api
}

func runFetch(t *testing.T, api *fetchAPI) (f *fixture, out string, err error) {
	t.Helper()
	f = newFixture(t)
	path := filepath.Join(f.runner, "ca.pem")
	block := &pem.Block{Type: "CERTIFICATE", Bytes: api.server.Certificate().Raw}
	if err := os.WriteFile(path, pem.EncodeToMemory(block), 0o644); err != nil {
		t.Fatal(err)
	}
	f.env["AMO_JWT_ISSUER"] = "issuer"
	f.env["AMO_JWT_SECRET"] = "secret"
	f.env["VERSION"] = "0.3.0"
	f.env["EXTENSION_ID"] = "frostmarks@frostyard.invalid"
	f.env["API"] = api.server.URL + "/api/v5"
	f.env["CURL_CA_BUNDLE"] = path
	out, err = f.run(runOf(t, stepByName(t, jobs(t, "release-finish.yml")["fetch"], "Fetch the signed version")))
	return f, out, err
}

func TestFinishFetchSendsTheCredentialOnlyToAMO(t *testing.T) {
	body := []byte("signed xpi\n")
	good := digestOf(body)
	serveFile := func(w http.ResponseWriter, r *http.Request) { _, _ = w.Write(body) }
	same := func(r *http.Request) string { return "https://" + r.Host + "/file.xpi" }
	detail := func(channel, version, status, digest string) func(*http.Request) string {
		return func(r *http.Request) string { return versionDetail(channel, version, status, digest, same(r)) }
	}
	cases := []struct {
		name   string
		detail func(*http.Request) string
	}{
		{name: "a channel mismatch", detail: detail("listed", "0.3.0", "public", good)},
		{name: "a version mismatch", detail: detail("unlisted", "0.3.1", "public", good)},
		{name: "an unsigned file", detail: detail("unlisted", "0.3.0", "unreviewed", good)},
		{name: "a digest mismatch", detail: detail("unlisted", "0.3.0", "public", digestOf([]byte("other")))},
	}
	t.Run("a signed version", func(t *testing.T) {
		api := newFetchAPI(t, detail("unlisted", "0.3.0", "public", good), serveFile)
		f, out, err := runFetch(t, api)
		if err != nil {
			t.Fatalf("the step fails: %v\n%s", err, out)
		}
		if got := f.read("workspace/dist/frostmarks-firefox.xpi"); got != string(body) {
			t.Errorf("the downloaded file is %q, want %q", got, body)
		}
		if got := f.read("workspace/dist/frostmarks-firefox.xpi.sha256"); !strings.HasPrefix(got, good[7:]+"  dist/frostmarks-firefox.xpi") {
			t.Errorf("the sidecar holds %q, want the signed file's relative path", got)
		}
		api.mu.Lock()
		defer api.mu.Unlock()
		if !strings.HasPrefix(api.auth["detail"], "JWT ") || api.auth["file"] != "" {
			t.Errorf("the credential went to %q and the file host got %q", api.auth["detail"], api.auth["file"])
		}
	})
	for _, test := range cases {
		t.Run(test.name, func(t *testing.T) {
			if _, out, err := runFetch(t, newFetchAPI(t, test.detail, serveFile)); err == nil {
				t.Fatalf("the step passes, and it must fail\n%s", out)
			}
		})
	}
	t.Run("a redirect to another origin", func(t *testing.T) {
		var second atomic.Int64
		target := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			second.Add(1)
			http.NotFound(w, r)
		}))
		defer target.Close()
		api := newFetchAPI(t, detail("unlisted", "0.3.0", "public", good), func(w http.ResponseWriter, r *http.Request) {
			http.Redirect(w, r, target.URL+"/file.xpi", http.StatusFound)
		})
		if _, out, err := runFetch(t, api); err == nil {
			t.Fatalf("a redirect to another origin passes\n%s", out)
		}
		if got := second.Load(); got != 0 {
			t.Errorf("the other origin is contacted %d times", got)
		}
	})
	t.Run("a file on another origin", func(t *testing.T) {
		api := newFetchAPI(t, func(r *http.Request) string {
			return versionDetail("unlisted", "0.3.0", "public", good, "https://example.com/file.xpi")
		}, serveFile)
		if _, out, err := runFetch(t, api); err == nil {
			t.Fatalf("a file on another origin passes\n%s", out)
		}
	})
}

func TestSignedVersionReachesTheSharedPipeline(t *testing.T) {
	pipeline := jobs(t, "release-finish.yml")["pipeline"]
	if got := get(pipeline, "uses"); got == nil || got.Value != "./.github/workflows/release-pipeline.yml" {
		t.Fatal("the finish workflow does not reach the shared pipeline")
	}
	if names := needsOf(t, pipeline); !slices.Equal(names, []string{"build", "fetch"}) {
		t.Errorf("the pipeline job needs %v, want build and fetch", names)
	}
	chain := jobs(t, "release-pipeline.yml")
	if names := needsOf(t, chain["package"]); !slices.Equal(names, []string{"check"}) {
		t.Errorf("the package job needs %v, want check", names)
	}
	if names := needsOf(t, chain["release"]); !slices.Equal(names, []string{"package"}) {
		t.Errorf("the release job needs %v, want package", names)
	}
}
