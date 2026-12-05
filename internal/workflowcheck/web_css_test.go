package workflowcheck

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// makeRule returns a Makefile target's prerequisites and its live recipe.
// The prerequisites are the fields before the first '#', so a '##' help
// comment never supplies one. The recipe is the run of TAB-indented lines after
// the target: a column-zero line, including a commented-out command, is not a
// recipe line, and a blank line ends the recipe.
func makeRule(t *testing.T, lines []string, name string) (prereqs, recipe []string) {
	t.Helper()
	for i, line := range lines {
		if !strings.HasPrefix(line, name+":") {
			continue
		}
		head := line
		if hash := strings.Index(head, "#"); hash >= 0 {
			head = head[:hash]
		}
		prereqs = strings.Fields(head)[1:]
		for j := i + 1; j < len(lines) && strings.HasPrefix(lines[j], "\t"); j++ {
			recipe = append(recipe, strings.TrimPrefix(lines[j], "\t"))
		}
		return prereqs, recipe
	}
	t.Fatalf("the Makefile has no %s target", name)
	return nil, nil
}

// contains reports whether fields holds name as a whole field.
func contains(fields []string, name string) bool {
	for _, field := range fields {
		if field == name {
			return true
		}
	}
	return false
}

// TestWebCSSGuardIsInCIPR checks that the pull request's gate builds the
// production CSS and checks the sheet's rules (frostmarks#53): make ci runs
// web-css-check, which depends on web-build so the gate shares that recipe and
// does not build its own, and whose live recipe runs the checker, with no
// ignored status and no error masking.
func TestWebCSSGuardIsInCIPR(t *testing.T) {
	makefile, err := os.ReadFile(filepath.Join("..", "..", "Makefile"))
	if err != nil {
		t.Fatal(err)
	}
	lines := strings.Split(string(makefile), "\n")

	ciPrereqs, _ := makeRule(t, lines, "ci")
	if !contains(ciPrereqs, "web-css-check") {
		t.Errorf("make ci runs no web-css-check: its prerequisites are %q", ciPrereqs)
	}

	buildPrereqs, recipe := makeRule(t, lines, "web-css-check")
	if !contains(buildPrereqs, "web-build") {
		t.Errorf("web-css-check depends on %q, want web-build", buildPrereqs)
	}

	// The checker must run as a live command, not skipped and not masked, and
	// the target must not build the app its own way.
	const checker = "scripts/check-dialog-css.mjs dist"
	runs := false
	for _, command := range recipe {
		if strings.HasPrefix(command, "-") {
			t.Errorf("web-css-check ignores a failure with %q", command)
		}
		if strings.Contains(command, "|| true") {
			t.Errorf("web-css-check masks a failure with %q", command)
		}
		if strings.Contains(command, checker) {
			runs = true
		}
		for _, build := range []string{"vite build", "pnpm run build", "tsc "} {
			if strings.Contains(command, build) {
				t.Errorf("web-css-check builds the app itself with %q, want web-build's recipe", command)
			}
		}
	}
	if !runs {
		t.Errorf("web-css-check runs no live %s command: its recipe is %q", checker, recipe)
	}

	if _, err := os.Stat(filepath.Join("..", "..", "web", "scripts", "check-dialog-css.mjs")); err != nil {
		t.Errorf("web/scripts/check-dialog-css.mjs: %v", err)
	}
}
