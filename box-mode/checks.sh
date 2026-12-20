# The checks box mode's shell scripts share (paseo-daemon-ns.sh, paseo-cli-ns.sh): read with `.`, never run. It lies
# beside them, and whoever copies them copies it too. It defines functions only and runs nothing.

# Prints the one sentence $1 on stderr and ends the script with 78 (EX_CONFIG): every refusal of box mode.
refuse() {
  printf '%s\n' "$1" >&2
  exit 78
}

# Whether $1 is a folder reached without links: no link itself, and none on the way (`realpath -e` gives it back as
# it is).
folder_without_links() {
  [ -d "$1" ] && [ ! -L "$1" ] && [ "$(realpath -e -- "$1")" = "$1" ]
}

# The owner of $1 as the namespace (`podman unshare`) sees it: sets owner (uid:gid), owner_uid and owner_gid, and
# owner_kind: `host` for 0 in uid or gid (the host user itself, whose file is no box's), `outside` for the overflow
# uid (an owner outside the namespace, as root and every other host user show there), else `box`.
owner_of() {
  owner=$(stat -c %u:%g -- "$1")
  owner_uid=${owner%%:*}
  owner_gid=${owner#*:}
  if [ "$owner_uid" -eq 0 ] || [ "$owner_gid" -eq 0 ]; then
    owner_kind=host
  elif [ "$owner_uid" -eq "$(cat /proc/sys/kernel/overflowuid)" ]; then
    owner_kind=outside
  else
    owner_kind=box
  fi
}
