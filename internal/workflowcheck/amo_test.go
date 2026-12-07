package workflowcheck

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"go.yaml.in/yaml/v3"
)

// amoSecretMark is the text that marks a job as 1 of the AMO secrets' readers.
const amoSecretMark = "secrets.AMO_JWT_"

func jobs(t *testing.T, workflow string) map[string]*yaml.Node {
	t.Helper()
	root, ok := workflows(t)[workflow]
	if !ok {
		t.Fatalf("no .github/workflows/%s", workflow)
	}
	node := get(root, "jobs")
	if node == nil {
		t.Fatalf("%s has no jobs", workflow)
	}
	out := map[string]*yaml.Node{}
	for i := 0; i+1 < len(node.Content); i += 2 {
		out[node.Content[i].Value] = node.Content[i+1]
	}
	return out
}

// readsAMOSecret reports whether 1 job's subtree holds an AMO secret expression.

func stepByName(t *testing.T, job *yaml.Node, name string) *yaml.Node {
	t.Helper()
	steps := get(job, "steps")
	if steps == nil || steps.Kind != yaml.SequenceNode {
		t.Fatalf("the job has no steps")
	}
	for _, step := range steps.Content {
		if got := get(step, "name"); got != nil && got.Value == name {
			return step
		}
	}
	t.Fatalf("the job has no step %q", name)
	return nil
}

// runOf returns 1 step's run script.

func runOf(t *testing.T, step *yaml.Node) string {
	t.Helper()
	run := get(step, "run")
	if run == nil {
		t.Fatal("the step runs no script")
	}
	return run.Value
}

// heredoc returns the body of 1 heredoc in a script, from the line that opens
// it with marker to the line that holds marker alone.

func heredoc(t *testing.T, script, marker string) string {
	t.Helper()
	lines := strings.Split(script, "\n")
	open := -1
	for i, line := range lines {
		if strings.Contains(line, "<<"+"'"+marker+"'") {
			open = i
			break
		}
	}
	if open < 0 {
		t.Fatalf("the script opens no %s heredoc", marker)
	}
	for i := open + 1; i < len(lines); i++ {
		if lines[i] == marker {
			return strings.Join(lines[open+1:i], "\n") + "\n"
		}
	}
	t.Fatalf("the script's %s heredoc never closes", marker)
	return ""
}

// decodeSegment returns 1 JWT segment's bytes.

func readsAMOSecret(job *yaml.Node) bool {
	found := false
	walk(job, func(m *yaml.Node) {
		for i := 0; i+1 < len(m.Content); i += 2 {
			if strings.Contains(m.Content[i+1].Value, amoSecretMark) {
				found = true
			}
		}
	})
	return found
}

// checkoutSteps returns the action references of 1 job's checkouts.

func checkoutSteps(job *yaml.Node) []string {
	var out []string
	walk(job, func(m *yaml.Node) {
		if ref := get(m, "uses"); ref != nil && strings.HasPrefix(ref.Value, "actions/checkout@") {
			out = append(out, ref.Value)
		}
	})
	return out
}

// runScripts returns the run scripts of 1 job.

func runScripts(job *yaml.Node) []string {
	var out []string
	walk(job, func(m *yaml.Node) {
		if run := get(m, "run"); run != nil {
			out = append(out, run.Value)
		}
	})
	return out
}

// TestAMOSecretsHaveOneReaderEach checks where the AMO secrets are read: the
// validation's secret-holding job and the release's signing job. Neither checks
// out code, so no repository code runs with the key in reach, and both time
// out.

func decodeSegment(t *testing.T, segment string) []byte {
	t.Helper()
	raw, err := base64.RawURLEncoding.DecodeString(segment)
	if err != nil {
		t.Fatalf("decode the segment %q: %v", segment, err)
	}
	return raw
}

func TestOnlyAllowlistedJobsReadTheAMOSecrets(t *testing.T) {
	var readers []string
	for name := range workflows(t) {
		for jobName, job := range jobs(t, name) {
			where := name + "/" + jobName
			if uses := get(job, "uses"); uses != nil && strings.Contains(uses.Value, "release-pipeline") && get(job, "secrets") != nil {
				t.Errorf("%s passes secrets to the pipeline", where)
			}
			if !readsAMOSecret(job) {
				continue
			}
			readers = append(readers, where)
			steps := 0
			for _, step := range get(job, "steps").Content {
				if readsAMOSecret(step) {
					steps++
				}
			}
			if got := checkoutSteps(job); len(got) > 0 {
				t.Errorf("%s reads a secret and checks out code: %v", where, got)
			}
			if get(job, "timeout-minutes") == nil || steps != 1 {
				t.Errorf("%s has no timeout or %d secret steps, want 1", where, steps)
			}
		}
	}
	slices.Sort(readers)
	if want := []string{"amo-validate.yml/validate", "release-finish.yml/fetch", "release.yml/sign"}; !slices.Equal(readers, want) {
		t.Errorf("the readers are %v, want %v", readers, want)
	}
	mustLack(t, runScripts(jobs(t, "release-finish.yml")["fetch"]), "web-ext", "unzip", "tar ", "node ", "npm ", "pnpm ", "make ", "go run", "cd dist")
	call := get(get(workflows(t)["release-pipeline.yml"], "on"), "workflow_call")
	if call == nil || get(call, "secrets") != nil {
		t.Error("the shared pipeline is not a secretless reusable workflow")
	}
}

// TestAMORequestsCarryAFreshJWT checks the validation's requests: each 1 is
// authorized by an HS256 JWT with the issuer, a unique jti, iat and a short exp,
// minted for that request, and no request uses Basic auth.

// TestReleaseSigningPrecedesPackaging checks the release's order: the build job
// holds no secret and compiles the unsigned extension, the signing job sends it
// and times out, and the package is built only after the signed archive came
// back.

func TestValidationBuildRefusesSHAOutsideMain(t *testing.T) {
	build := jobs(t, "amo-validate.yml")["build"]
	if build == nil {
		t.Fatal("amo-validate.yml has no job build")
	}
	if readsAMOSecret(build) {
		t.Error("the validation's build job reads an AMO secret")
	}
	condition := get(build, "if")
	if condition == nil || !strings.Contains(condition.Value, "refs/heads/main") {
		t.Error("the validation's build job runs off main")
	}
	scripts := runScripts(build)
	if !scriptHolds(scripts, "git merge-base --is-ancestor") || !scriptHolds(scripts, "origin/main") || !scriptHolds(scripts, "exit 1") {
		t.Error("the validation's build job does not refuse a SHA outside origin/main")
	}
	if got := checkoutSteps(build); len(got) != 1 {
		t.Errorf("the validation's build job checks out %d times, want 1", len(got))
	}
}

// TestExtensionLintIsInCIPR checks the pull request's extension lint: make ci
// runs the web-ext lint of the unsigned build, --self-hosted.

func TestAMORequestsCarryAFreshJWT(t *testing.T) {
	validate := jobs(t, "amo-validate.yml")["validate"]
	if validate == nil {
		t.Fatal("amo-validate.yml has no job validate")
	}
	script := heredoc(t, runOf(t, stepByName(t, validate, "Write the token minter")), "JWT")
	minter := filepath.Join(t.TempDir(), "amo-jwt.py")
	if err := os.WriteFile(minter, []byte(script), 0o600); err != nil {
		t.Fatalf("write the minter: %v", err)
	}
	const issuer, secret = "dummy-issuer", "dummy-secret"
	mint := func() map[string]any {
		t.Helper()
		cmd := exec.Command("python3", minter)
		cmd.Env = append(os.Environ(), "AMO_JWT_ISSUER="+issuer, "AMO_JWT_SECRET="+secret)
		out, err := cmd.Output()
		if err != nil {
			t.Fatalf("run the minter: %v", err)
		}
		parts := strings.Split(strings.TrimSpace(string(out)), ".")
		if len(parts) != 3 {
			t.Fatalf("the minter returns %d segments", len(parts))
		}
		header := map[string]any{}
		if err := json.Unmarshal(decodeSegment(t, parts[0]), &header); err != nil {
			t.Fatalf("read the header: %v", err)
		}
		if header["alg"] != "HS256" {
			t.Errorf("the header names %v, want HS256", header["alg"])
		}
		mac := hmac.New(sha256.New, []byte(secret))
		mac.Write([]byte(parts[0] + "." + parts[1]))
		want := base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
		if parts[2] != want {
			t.Error("the signature is not the HS256 of the first 2 segments")
		}
		claims := map[string]any{}
		if err := json.Unmarshal(decodeSegment(t, parts[1]), &claims); err != nil {
			t.Fatalf("read the claims: %v", err)
		}
		return claims
	}
	first, second := mint(), mint()
	if first["iss"] != issuer {
		t.Errorf("the issuer is %v, want %q", first["iss"], issuer)
	}
	if first["jti"] == second["jti"] {
		t.Error("2 requests carry the same jti, and each request needs a new 1")
	}
	if got := len(first["jti"].(string)); got != 32 {
		t.Errorf("the jti is %d characters, want a 32-character uuid", got)
	}
	iat, exp := first["iat"].(float64), first["exp"].(float64)
	if exp <= iat || exp-iat > 300 {
		t.Errorf("the token's exp is %v and its iat %v, want a short life", exp, iat)
	}

	// Each request mints its own token, in its own curl command.
	upload := runOf(t, stepByName(t, validate, "Upload it for validation, then wait for the result"))
	requests := 0
	for _, line := range strings.Split(upload, "\n") {
		if !strings.Contains(line, "curl ") && !strings.Contains(line, "curl -") {
			continue
		}
		requests++
		if !strings.Contains(line, `Authorization: JWT $(token)`) {
			t.Errorf("a request is not authorized by a fresh JWT: %s", strings.TrimSpace(line))
		}
	}
	if requests < 2 {
		t.Fatalf("the validation sends %d requests, want Upload Create and Upload Detail", requests)
	}
	for _, banned := range []string{" -u ", "--user", "Basic "} {
		for _, script := range runScripts(validate) {
			if strings.Contains(script, banned) {
				t.Errorf("the validation's scripts hold %q, and Mozilla's API refuses Basic auth", banned)
			}
		}
	}
}

// TestAMOSidecarIsVerifiedBeforeTheSecret checks the sidecar the build job
// uploads against the archive, on its own terms: 1 line, the expected file
// name, a 64-character lower-case digest, and a digest that the archive itself
// has. The digest leaves the step as an output only.

func TestAMOSidecarIsVerifiedBeforeTheSecret(t *testing.T) {
	validate := jobs(t, "amo-validate.yml")["validate"]
	script := runOf(t, stepByName(t, validate, "Verify the archive and its sidecar"))
	if strings.Contains(script, "GITHUB_ENV") {
		t.Error("the verification writes to GITHUB_ENV, and only a step output may carry the digest")
	}
	name := "frostmarks-firefox.zip"
	archive := []byte("the archive's bytes")
	sum := sha256.Sum256(archive)
	digest := hex.EncodeToString(sum[:])
	cases := []struct {
		// name names the input.
		name string
		// sidecar is the sidecar's text, or "" for no sidecar.
		sidecar string
		// ok is whether the check must pass.
		ok bool
	}{
		{name: "the digest and its 1 name", sidecar: digest + "  " + name + "\n", ok: true},
		{name: "a missing sidecar", sidecar: "", ok: false},
		{name: "another name", sidecar: digest + "  other.zip\n", ok: false},
		{name: "an upper-case digest", sidecar: strings.ToUpper(digest) + "  " + name + "\n", ok: false},
		{name: "a short digest", sidecar: "abc  " + name + "\n", ok: false},
		{name: "2 lines", sidecar: digest + "  " + name + "\n" + digest + "  " + name + "\n", ok: false},
		{name: "another digest", sidecar: strings.Repeat("0", 64) + "  " + name + "\n", ok: false},
	}
	for _, test := range cases {
		t.Run(test.name, func(t *testing.T) {
			dir := t.TempDir()
			dist := filepath.Join(dir, "dist")
			if err := os.MkdirAll(dist, 0o755); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(filepath.Join(dist, name), archive, 0o644); err != nil {
				t.Fatal(err)
			}
			if test.sidecar != "" {
				if err := os.WriteFile(filepath.Join(dist, name+".sha256"), []byte(test.sidecar), 0o644); err != nil {
					t.Fatal(err)
				}
			}
			output := filepath.Join(dir, "output")
			cmd := exec.Command("bash", "-c", script)
			cmd.Dir = dir
			cmd.Env = append(os.Environ(), "GITHUB_OUTPUT="+output)
			err := cmd.Run()
			if test.ok {
				if err != nil {
					t.Fatalf("the good input fails: %v", err)
				}
				got, err := os.ReadFile(output)
				if err != nil {
					t.Fatalf("read the step output: %v", err)
				}
				if strings.TrimSpace(string(got)) != "digest="+digest {
					t.Errorf("the step output is %q, want the archive's digest only", got)
				}
				return
			}
			if err == nil {
				t.Fatal("the check passes, and it must refuse")
			}
			if got, _ := os.ReadFile(output); len(got) > 0 {
				t.Errorf("a refused input still wrote the output %q", got)
			}
		})
	}
}

// TestAMOSecretIsReadInOneStep checks where the AMO key is read: 1 step of the
// validation, and 1 step of the release's signing job, which maps Mozilla's 2
// secret names to the names web-ext reads.

func scriptHolds(scripts []string, want string) bool {
	for _, script := range scripts {
		if strings.Contains(script, want) {
			return true
		}
	}
	return false
}

// stepIndex returns 1 named step's position in its job.
func stepIndex(t *testing.T, job *yaml.Node, name string) int {
	t.Helper()
	steps := get(job, "steps")
	if steps == nil {
		t.Fatal("the job has no steps")
	}
	for i, step := range steps.Content {
		if got := get(step, "name"); got != nil && got.Value == name {
			return i
		}
	}
	t.Fatalf("the job has no step %q", name)
	return -1
}

// TestAMOCredentialStepStaysOutOfTheArtifact checks the validation's
// secret-holding step: it never enters the downloaded artifact's directory, it
// names every path outright, it keeps its own files outside the download, its
// Python runs isolated, and the artifact's entries are refused before the key
// is in reach.
func TestAMOCredentialStepStaysOutOfTheArtifact(t *testing.T) {
	validate := jobs(t, "amo-validate.yml")["validate"]
	const secretStep = "Upload it for validation, then wait for the result"
	const entryStep = "Check the downloaded artifact's entries"
	script := runOf(t, stepByName(t, validate, secretStep))
	if strings.Contains(script, "cd dist") || strings.Contains(script, "cd \"dist\"") {
		t.Error("the credential step enters the downloaded artifact's directory")
	}
	for _, line := range strings.Split(script, "\n") {
		trimmed := strings.TrimSpace(line)
		if strings.HasPrefix(trimmed, "cd ") {
			t.Errorf("the credential step changes directory: %s", trimmed)
		}
		if strings.Contains(trimmed, "python3") && !strings.Contains(trimmed, "python3 -I") {
			t.Errorf("a Python call is not isolated with -I: %s", trimmed)
		}
	}
	for _, want := range []string{
		`archive="$GITHUB_WORKSPACE/dist/frostmarks-firefox.zip"`,
		`upload="$RUNNER_TEMP/upload.json"`,
		`detail="$RUNNER_TEMP/detail.json"`,
		`verdict="$RUNNER_TEMP/verdict"`,
		`-F "upload=@${archive}"`,
	} {
		if !strings.Contains(script, want) {
			t.Errorf("the credential step does not hold %s", want)
		}
	}
	// The entry check runs first, and holds no key.
	if stepIndex(t, validate, entryStep) > stepIndex(t, validate, secretStep) {
		t.Error("the artifact's entries are checked after the key is in reach")
	}
	for _, step := range get(validate, "steps").Content {
		name := get(step, "name")
		if name != nil && name.Value == entryStep && readsAMOSecret(step) {
			t.Error("the entry check holds the AMO key")
		}
	}
}

// TestAMOArtifactEntriesAreStrict checks the entry check on its own: exactly the
// 2 expected regular files pass, and a 3rd entry, a directory, a link or a
// missing file is refused.
func TestAMOArtifactEntriesAreStrict(t *testing.T) {
	validate := jobs(t, "amo-validate.yml")["validate"]
	script := runOf(t, stepByName(t, validate, "Check the downloaded artifact's entries"))
	const archive = "frostmarks-firefox.zip"
	const sidecar = "frostmarks-firefox.zip.sha256"
	cases := []struct {
		// name names the input.
		name string
		// make builds the dist directory.
		make func(t *testing.T, dist string)
		// ok is whether the check must pass.
		ok bool
	}{
		{name: "the 2 expected files", ok: true, make: func(t *testing.T, dist string) {
			writeFile(t, filepath.Join(dist, archive), "archive")
			writeFile(t, filepath.Join(dist, sidecar), "digest  "+archive+"\n")
		}},
		{name: "a 3rd entry", make: func(t *testing.T, dist string) {
			writeFile(t, filepath.Join(dist, archive), "archive")
			writeFile(t, filepath.Join(dist, sidecar), "digest  "+archive+"\n")
			writeFile(t, filepath.Join(dist, "notes.txt"), "from the build\n")
		}},
		{name: "a directory", make: func(t *testing.T, dist string) {
			writeFile(t, filepath.Join(dist, archive), "archive")
			writeFile(t, filepath.Join(dist, sidecar), "digest  "+archive+"\n")
			if err := os.Mkdir(filepath.Join(dist, "extra"), 0o755); err != nil {
				t.Fatal(err)
			}
		}},
		{name: "a link", make: func(t *testing.T, dist string) {
			writeFile(t, filepath.Join(dist, archive), "archive")
			if err := os.Symlink(filepath.Join(dist, archive), filepath.Join(dist, sidecar)); err != nil {
				t.Fatal(err)
			}
		}},
		{name: "a missing sidecar", make: func(t *testing.T, dist string) {
			writeFile(t, filepath.Join(dist, archive), "archive")
		}},
	}
	for _, test := range cases {
		t.Run(test.name, func(t *testing.T) {
			dir := t.TempDir()
			dist := filepath.Join(dir, "dist")
			if err := os.Mkdir(dist, 0o755); err != nil {
				t.Fatal(err)
			}
			test.make(t, dist)
			cmd := exec.Command("bash", "-c", script)
			cmd.Dir = dir
			err := cmd.Run()
			switch {
			case test.ok && err != nil:
				t.Fatalf("the expected entries are refused: %v", err)
			case !test.ok && err == nil:
				t.Fatal("the check passes, and it must refuse")
			}
		})
	}
}

// writeFile writes 1 test file.
func writeFile(t *testing.T, path, body string) {
	t.Helper()
	if err := os.WriteFile(path, []byte(body), 0o644); err != nil {
		t.Fatal(err)
	}
}

// TestAMOSecretIsReadInOneStep checks where the AMO key is read: 1 step of the
// validation, and 1 step of the release's signing job, which maps Mozilla's 2
// secret names to the names web-ext reads.
func TestAMOSecretIsReadInOneStep(t *testing.T) {
	type reader struct {
		// where is the workflow and the job.
		where string
		// names are the environment names the step gives the key.
		names []string
	}
	var readers []reader
	for workflow := range workflows(t) {
		for jobName, job := range jobs(t, workflow) {
			steps := get(job, "steps")
			if steps == nil {
				continue
			}
			for _, step := range steps.Content {
				if !readsAMOSecret(step) {
					continue
				}
				env := get(step, "env")
				var names []string
				if env != nil {
					for i := 0; i+1 < len(env.Content); i += 2 {
						if strings.Contains(env.Content[i+1].Value, amoSecretMark) {
							names = append(names, env.Content[i].Value)
						}
					}
				}
				readers = append(readers, reader{where: workflow + "/" + jobName, names: names})
			}
		}
	}
	if len(readers) != 3 {
		t.Fatalf("the AMO key is read in %d steps, want 3: %v", len(readers), readers)
	}
	want := map[string][]string{
		"amo-validate.yml/validate": {"AMO_JWT_ISSUER", "AMO_JWT_SECRET"},
		"release-finish.yml/fetch":  {"AMO_JWT_ISSUER", "AMO_JWT_SECRET"},
		"release.yml/sign":          {"WEB_EXT_API_KEY", "WEB_EXT_API_SECRET"},
	}
	for _, got := range readers {
		if strings.Join(got.names, ",") != strings.Join(want[got.where], ",") {
			t.Errorf("%s reads the key as %v, want %v", got.where, got.names, want[got.where])
		}
	}
}

// TestSignerToolingIsLockedAndSecretless checks the release's split: a
// secretless job installs the lockfile's tools with no install scripts, and the
// signing job runs that tooling from its artifact, with no checkout and no
// `npm install`, and sends the source archive.
func TestSignerToolingIsLockedAndSecretless(t *testing.T) {
	release := jobs(t, "release.yml")
	signer, sign := release["signer"], release["sign"]
	if signer == nil || sign == nil {
		t.Fatal("release.yml has no job signer or sign")
	}
	if readsAMOSecret(signer) {
		t.Error("the signer's job reads the AMO key")
	}
	if len(checkoutSteps(signer)) != 1 {
		t.Error("the signer's job does not check out the repository's lockfile")
	}
	signerScripts := runScripts(signer)
	for _, want := range []string{"--frozen-lockfile", "--ignore-scripts", "--node-linker=hoisted"} {
		if !scriptHolds(signerScripts, want) {
			t.Errorf("the signer's install lacks %s", want)
		}
	}
	if len(checkoutSteps(sign)) != 0 {
		t.Error("the signing job checks out code")
	}
	signScripts := runScripts(sign)
	if !scriptHolds(signScripts, "web-ext.js") || !scriptHolds(signScripts, " sign") {
		t.Error("the signing job runs no web-ext sign")
	}
	if !scriptHolds(signScripts, "--upload-source-code") {
		t.Error("the signing job sends no source archive")
	}
	for _, banned := range []string{"npm install", "pnpm install", "npm ci"} {
		if scriptHolds(signScripts, banned) {
			t.Errorf("the signing job installs a package with %q, and its tools come from the signer's artifact", banned)
		}
	}
	// The tooling and the source arrive from the 2 secretless jobs, not from the
	// unsigned build.
	var downloaded []string
	for _, step := range get(sign, "steps").Content {
		with := get(step, "with")
		if with == nil {
			continue
		}
		if name := get(with, "name"); name != nil {
			downloaded = append(downloaded, name.Value)
		}
	}
	for _, want := range []string{"signer", "extension-source", "extension-firefox-unsigned"} {
		if !slicesContains(downloaded, want) {
			t.Errorf("the signing job does not download the %s artifact", want)
		}
	}
}

// TestFirefoxESRIsAPinnedMozillaArchive checks the signed add-on's check: it
// installs Mozilla's own ESR archive, verified by the SHA-256 that the shared
// pipeline pins, keeps signatures required, and installs no distribution's
// firefox-esr, whose apt source no longer holds it.
func TestFirefoxESRIsAPinnedMozillaArchive(t *testing.T) {
	check := jobs(t, "release-pipeline.yml")["check"]
	if check == nil {
		t.Fatal("release-pipeline.yml has no job check")
	}
	root := workflows(t)["release-pipeline.yml"]
	env := get(root, "env")
	var url, sum string
	for i := 0; env != nil && i+1 < len(env.Content); i += 2 {
		switch env.Content[i].Value {
		case "ESR_URL":
			url = env.Content[i+1].Value
		case "ESR_SHA256":
			sum = env.Content[i+1].Value
		}
	}
	if !strings.HasPrefix(url, "https://archive.mozilla.org/pub/firefox/releases/") || !strings.Contains(url, "esr/") {
		t.Errorf("the check's Firefox URL is %q, want Mozilla's ESR archive", url)
	}
	if len(sum) != 64 || strings.Trim(sum, "0123456789abcdef") != "" {
		t.Errorf("the check's SHA-256 is %q, want 64 lower-case hex digits", sum)
	}
	scripts := runScripts(check)
	if !scriptHolds(scripts, "sha256sum -c -") {
		t.Error("the check installs Mozilla's archive without verifying its SHA-256")
	}
	if !scriptHolds(scripts, `xpinstall.signatures.required", true)`) {
		t.Error("the check's profile does not require signatures")
	}
	for _, script := range scripts {
		for _, line := range strings.Split(script, "\n") {
			if strings.Contains(line, "apt-get install") && strings.Contains(line, "firefox") {
				t.Errorf("the check installs a distribution's Firefox: %s", strings.TrimSpace(line))
			}
		}
	}
}

// TestSourceArchiveComesFromTheTaggedCommit checks the source Mozilla reviews:
// the build job archives the tagged commit's extension directory, and the
// signing job sends that archive without executing it. A finish run sends no
// source: the version it finishes was submitted with its own.
func TestSourceArchiveComesFromTheTaggedCommit(t *testing.T) {
	scripts := runScripts(jobs(t, "release.yml")["build"])
	if !scriptHolds(scripts, "git archive") || !scriptHolds(scripts, "HEAD extension") {
		t.Error("the build job archives no source from the tagged commit")
	}
	if !scriptHolds(scripts, "SOURCE.md") {
		t.Error("the build job checks for no build instructions in the archive")
	}
}

// slicesContains reports whether 1 list holds 1 value.
func slicesContains(values []string, want string) bool {
	for _, value := range values {
		if value == want {
			return true
		}
	}
	return false
}

// TestReleaseSigningPrecedesPackaging checks the release's order: the build job
// holds no secret and compiles the unsigned extension, the signing job sends it
// and times out, and the shared pipeline runs only after the signed archive came
// back, its install check before the package and the release.
func TestReleaseSigningPrecedesPackaging(t *testing.T) {
	release := jobs(t, "release.yml")
	build, sign, pipeline := release["build"], release["sign"], release["pipeline"]
	if build == nil || sign == nil || pipeline == nil {
		t.Fatalf("release.yml has no job build, sign or pipeline")
	}
	if readsAMOSecret(build) {
		t.Error("the build job reads an AMO secret")
	}
	if needs := needsOf(t, sign); !slices.Contains(needs, "build") {
		t.Errorf("the signing job needs %v, want build", needs)
	}
	if !scriptHolds(runScripts(sign), "timeout") || !scriptHolds(runScripts(sign), "web-ext sign") {
		t.Error("the signing job runs no timed web-ext sign")
	}
	if !scriptHolds(runScripts(sign), "timeout --signal=TERM 1320") || !scriptHolds(runScripts(sign), "--timeout 300000") || !scriptHolds(runScripts(sign), "--approval-timeout 900000") {
		t.Error("the signing job does not give Mozilla the full 15 minutes")
	}
	if got := get(sign, "timeout-minutes"); got == nil || got.Value != "30" {
		t.Error("the signing job has no 30-minute floor")
	}
	if got := get(pipeline, "uses"); got == nil || got.Value != "./.github/workflows/release-pipeline.yml" {
		t.Fatalf("release.yml's pipeline job uses %v, want the shared release pipeline", got)
	}
	if names := needsOf(t, pipeline); !slices.Contains(names, "sign") {
		t.Errorf("the pipeline job needs %v, want sign", names)
	}
	chain := jobs(t, "release-pipeline.yml")
	check, pkg, rel := chain["check"], chain["package"], chain["release"]
	if check == nil || pkg == nil || rel == nil {
		t.Fatal("release-pipeline.yml has no job check, package or release")
	}
	if names := needsOf(t, pkg); !slices.Equal(names, []string{"check"}) {
		t.Errorf("the package job needs %v, want check, so a failed install check builds nothing", names)
	}
	if names := needsOf(t, rel); !slices.Equal(names, []string{"package"}) {
		t.Errorf("the release job needs %v, want package", names)
	}
	compare := runOf(t, stepByName(t, check, "Compare the signed archive with the rebuild"))
	mustHold(t, compare, "set -eu", "sha256sum -c dist/frostmarks-firefox.xpi.sha256", "go run ./internal/cmd/xpicompare")
	mustLack(t, []string{compare}, "|| true", "|| :")
	if !scriptHolds(runScripts(pkg), "make deb") {
		t.Error("the package job runs no make deb")
	}
}

// needsOf returns the job names in 1 job's needs list.
func needsOf(t *testing.T, job *yaml.Node) []string {
	t.Helper()
	node := get(job, "needs")
	if node == nil {
		return nil
	}
	if node.Kind == yaml.ScalarNode {
		return []string{node.Value}
	}
	var out []string
	for _, item := range node.Content {
		out = append(out, item.Value)
	}
	return out
}

// TestSignerArchiveDigestIsBound checks the signing job's trust in the signer
// archive: the digest is the signer job's own output, the signing job hashes
// the archive against it before it unpacks anything, and the check runs with no
// key in reach.
func TestSignerArchiveDigestIsBound(t *testing.T) {
	release := jobs(t, "release.yml")
	signer, sign := release["signer"], release["sign"]
	if signer == nil || sign == nil {
		t.Fatal("release.yml has no job signer or sign")
	}
	outputs := get(signer, "outputs")
	if outputs == nil || get(outputs, "signer-sha256") == nil {
		t.Fatal("the signer job publishes no signer-sha256 output")
	}
	source := get(outputs, "signer-sha256").Value
	if !strings.HasPrefix(source, "${{ steps.") || !strings.HasSuffix(source, ".outputs.sha256 }}") {
		t.Errorf("the signer digest comes from %q, want a step output of the signer job", source)
	}
	if readsAMOSecret(signer) {
		t.Error("the signer's job holds the AMO key")
	}

	const check = "Check the signer archive's digest"
	const unpack = "Unpack the signer's tools"
	const signing = "Sign"
	checkIndex := stepIndex(t, sign, check)
	if checkIndex > stepIndex(t, sign, unpack) {
		t.Error("the digest is checked after the archive is unpacked")
	}
	if checkIndex > stepIndex(t, sign, signing) {
		t.Error("the digest is checked after the key is in reach")
	}
	step := stepByName(t, sign, check)
	if readsAMOSecret(step) {
		t.Error("the digest check holds the AMO key")
	}
	env := get(step, "env")
	if env == nil || get(env, "SIGNER_SHA256") == nil {
		t.Fatal("the digest check takes no SIGNER_SHA256")
	}
	if got, want := get(env, "SIGNER_SHA256").Value, "${{ needs.signer.outputs.signer-sha256 }}"; got != want {
		t.Errorf("the expected digest is %q, want %q", got, want)
	}
	if needs := needsOf(t, sign); !slices.Contains(needs, "signer") {
		t.Errorf("the signing job needs %v, and its digest comes from signer", needs)
	}
	if !scriptHolds(runScripts(sign), `sha256sum signer/signer.tar.gz`) {
		t.Error("the signing job does not hash the archive it received")
	}
}

// TestSignerArchiveTamperIsRefused checks the digest check on its own: a
// matching digest passes, and a modified archive, a missing digest or an
// upper-case digest is refused.
func TestSignerArchiveTamperIsRefused(t *testing.T) {
	sign := jobs(t, "release.yml")["sign"]
	script := runOf(t, stepByName(t, sign, "Check the signer archive's digest"))
	const name = "signer/signer.tar.gz"
	const good = "the signer's tools"
	cases := []struct {
		// name names the input.
		name string
		// body is the archive's content.
		body string
		// none sends no digest.
		none bool
		// other sends a digest of another body.
		other bool
		// upper sends the digest in upper case.
		upper bool
		// ok is whether the check must pass.
		ok bool
	}{
		{name: "a matching digest", body: good, ok: true},
		{name: "a modified archive", body: good + ", plus 1 byte", other: true},
		{name: "no digest", body: good, none: true},
		{name: "an upper-case digest", body: good, upper: true},
	}
	for _, test := range cases {
		t.Run(test.name, func(t *testing.T) {
			dir := t.TempDir()
			path := filepath.Join(dir, name)
			if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(path, []byte(test.body), 0o644); err != nil {
				t.Fatal(err)
			}
			sum := sha256.Sum256([]byte(test.body))
			if test.other {
				sum = sha256.Sum256([]byte(good))
			}
			digest := hex.EncodeToString(sum[:])
			if test.none {
				digest = ""
			}
			if test.upper {
				digest = strings.ToUpper(digest)
			}
			cmd := exec.Command("bash", "-c", script)
			cmd.Dir = dir
			cmd.Env = append(os.Environ(), "SIGNER_SHA256="+digest)
			err := cmd.Run()
			switch {
			case test.ok && err != nil:
				t.Fatalf("a matching archive is refused: %v", err)
			case !test.ok && err == nil:
				t.Fatal("the check passes, and it must refuse")
			}
		})
	}
}
