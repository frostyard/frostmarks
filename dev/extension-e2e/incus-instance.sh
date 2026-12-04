# The ephemeral Incus instance of the extension's browser checks: its name,
# its launch, and the delete that removes only the instance this invocation
# launched (run.sh sources this).
#
# Why 1 file: cleanup must never remove another run's instance, so the name is
# unique to the invocation and the delete proves ownership with the token the
# launch put in the instance's config.
new_instance_name() {
	printf '%s-%s-%s' "$1" "$$" "$(date +%s)"
}
new_instance_token() {
	od -An -N16 -tx1 /dev/urandom | tr -d ' \n'
}
instance_launch() {
	name=$1
	image=$2
	token=$3
	memory=$4
	if ${INCUS:-incus} launch --ephemeral \
		--config user.owner=frostmarks \
		--config "user.run=$token" \
		--config "limits.memory=$memory" \
		"minideb:$image" "$name" >/dev/null; then
		return 0
	fi
	instance_delete "$name" "$token"
	return 1
}
instance_delete() {
	name=$1
	token=$2
	[ -n "$name" ] && [ -n "$token" ] || return 0
	got=$(${INCUS:-incus} config get "$name" user.run 2>/dev/null || true)
	[ "$got" = "$token" ] || return 0
	${INCUS:-incus} delete -f "$name" >/dev/null 2>&1 || true
}
