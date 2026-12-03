package workflowcheck

import (
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"go.yaml.in/yaml/v3"
)

// amoSecretMark is the text that marks a job as 1 of the AMO secrets' readers.
const amoSecretMark = "secrets.AMO_JWT_"

// jobs returns each job of 1 workflow by its name.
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

// TestAMOSecretsHaveOneReaderEach checks where the AMO secrets are read: 1 job
// builds the Firefox archive of a validation run and 1 job signs a release, and
// each holds the secrets. Neither checks out code, so no repository code runs
// with the key in reach, and both time out.
func TestAMOSecretsHaveOneReaderEach(t *testing.T) {
	var readers []string
	for name := range workflows(t) {
		for jobName, job := range jobs(t, name) {
			if !readsAMOSecret(job) {
				continue
			}
			readers = append(readers, name+"/"+jobName)
			if got := checkoutSteps(job); len(got) > 0 {
				t.Errorf("%s/%s reads an AMO secret and checks out code: %v", name, jobName, got)
			}
			if get(job, "timeout-minutes") == nil {
				t.Errorf("%s/%s reads an AMO secret and has no timeout", name, jobName)
			}
		}
	}
	slices.Sort(readers)
	want := []string{"amo-validate.yml/validate", "release.yml/sign"}
	if !slices.Equal(readers, want) {
		t.Errorf("the AMO secrets' readers are %v, want %v", readers, want)
	}
}

// TestReleaseSigningPrecedesPackaging checks the release's order: the build job
// holds no secret and compiles the unsigned extension, the signing job sends it
// and times out, and the package is built only after the signed archive came
// back.
func TestReleaseSigningPrecedesPackaging(t *testing.T) {
	release := jobs(t, "release.yml")
	build, sign, check, pkg := release["build"], release["sign"], release["check"], release["package"]
	if build == nil || sign == nil || check == nil || pkg == nil {
		t.Fatalf("release.yml has no job build, sign, check or package")
	}
	if readsAMOSecret(build) || readsAMOSecret(check) || readsAMOSecret(pkg) {
		t.Error("a release job that builds from the repository reads an AMO secret")
	}
	if needs := needsOf(t, sign); !slices.Contains(needs, "build") {
		t.Errorf("the signing job needs %v, want build", needs)
	}
	if needs := needsOf(t, pkg); !slices.Contains(needs, "sign") || !slices.Contains(needs, "check") {
		t.Errorf("the package job needs %v, want sign and check, so a failed or timed-out signing builds nothing", needs)
	}
	if !scriptHolds(runScripts(sign), "timeout") || !scriptHolds(runScripts(sign), "web-ext sign") {
		t.Error("the signing job runs no timed web-ext sign")
	}
	if !scriptHolds(runScripts(pkg), "make deb") {
		t.Error("the package job runs no make deb")
	}
}

// TestValidationBuildRefusesSHAOutsideMain checks the validation's first job: it
// builds only a commit of main, and it holds no secret.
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
func TestExtensionLintIsInCIPR(t *testing.T) {
	makefile, err := os.ReadFile(filepath.Join("..", "..", "Makefile"))
	if err != nil {
		t.Fatal(err)
	}
	var ci string
	for line := range strings.SplitSeq(string(makefile), "\n") {
		if strings.HasPrefix(line, "ci:") {
			ci = line
		}
	}
	if !strings.Contains(ci, "extension-lint") {
		t.Error("make ci runs no extension-lint")
	}
	pkg, err := os.ReadFile(filepath.Join("..", "..", "extension", "package.json"))
	if err != nil {
		t.Fatal(err)
	}
	var manifest struct {
		Scripts map[string]string `json:"scripts"`
	}
	if err := json.Unmarshal(pkg, &manifest); err != nil {
		t.Fatalf("read extension/package.json: %v", err)
	}
	if !strings.Contains(manifest.Scripts["lint:web-ext"], "web-ext lint --self-hosted") {
		t.Errorf("extension/package.json lints with %q, want web-ext lint --self-hosted", manifest.Scripts["lint:web-ext"])
	}
	// Only the release's signing job sends an archive under the credentials.
	for name := range workflows(t) {
		for jobName, job := range jobs(t, name) {
			for _, script := range runScripts(job) {
				if strings.Contains(script, "web-ext sign") && name+"/"+jobName != "release.yml/sign" {
					t.Errorf("%s/%s signs an add-on outside the release's signing job", name, jobName)
				}
			}
		}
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

// scriptHolds reports whether 1 of the scripts holds 1 text.
func scriptHolds(scripts []string, want string) bool {
	for _, script := range scripts {
		if strings.Contains(script, want) {
			return true
		}
	}
	return false
}
