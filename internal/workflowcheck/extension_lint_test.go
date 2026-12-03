package workflowcheck

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"go.yaml.in/yaml/v3"
)

// TestExtensionLintIsInCIPR checks the pull request's extension lint: make ci
// runs the web-ext lint of the unsigned build with --self-hosted, and no secret
// reaches it.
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
	// The pull request's gate reads no secret, and the lint runs in it.
	ciWorkflow, ok := workflows(t)["ci.yml"]
	if !ok {
		t.Fatal("no .github/workflows/ci.yml")
	}
	leak := false
	walk(ciWorkflow, func(m *yaml.Node) {
		for i := 0; i+1 < len(m.Content); i += 2 {
			if strings.Contains(m.Content[i+1].Value, "secrets.") {
				leak = true
			}
		}
	})
	if leak {
		t.Error("the pull request's gate reads a secret")
	}
}
