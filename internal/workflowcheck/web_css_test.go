package workflowcheck

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// TestWebCSSGuardIsInCIPR checks that the pull request's gate builds the
// production CSS and checks the sheet's rules (frostmarks#53): make ci runs
// web-css-check, which builds web/ as web-build does and hands the emitted
// dist to web/scripts/check-dialog-css.mjs.
func TestWebCSSGuardIsInCIPR(t *testing.T) {
	makefile, err := os.ReadFile(filepath.Join("..", "..", "Makefile"))
	if err != nil {
		t.Fatal(err)
	}
	lines := strings.Split(string(makefile), "\n")
	var ci string
	recipe := ""
	for i, line := range lines {
		if strings.HasPrefix(line, "ci:") {
			ci = line
		}
		if strings.HasPrefix(line, "web-css-check:") {
			if i+1 < len(lines) {
				recipe = lines[i+1]
			}
		}
	}
	if !strings.Contains(ci, "web-css-check") {
		t.Error("make ci runs no web-css-check")
	}
	// The recipe is the line after the target's own line.
	want := []string{"pnpm run build", "scripts/check-dialog-css.mjs dist"}
	for _, part := range want {
		if !strings.Contains(recipe, part) {
			t.Errorf("web-css-check runs %q, want it to run %q", strings.TrimSpace(recipe), part)
		}
	}
	if _, err := os.Stat(filepath.Join("..", "..", "web", "scripts", "check-dialog-css.mjs")); err != nil {
		t.Errorf("web/scripts/check-dialog-css.mjs: %v", err)
	}
}
