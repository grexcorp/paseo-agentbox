#!/bin/sh
# Box mode's network guard (docs/setup.md, "Box mode: the network guard"): nftables rules on the host that keep a
# built-in box from every address of the host and from Tailscale's service addresses, except DNS there. Run as root, with sudo; box mode's setup itself (setup.sh) needs no
# root and does not run it.
#
#   net-guard.sh on --user <the host user, who runs box mode's Podman>
#   net-guard.sh off
#   net-guard.sh check
#
# Rootless Podman's network (pasta) relays every connection of a box from the host's own network, as the host user:
# a box reaches each address of the host where a listener waits on it (the daemon listening on 0.0.0.0, a preview port
# on a tailnet address, sshd), also the address of an interface that is down, such as docker0, where Podman may point
# `host.containers.internal`. The rule drops each new connection the host user's processes open to a local address
# of the host (`fib daddr type local`) other than loopback; loopback stays open, which no box addresses
# (`--map-host-loopback none`, server/podman-boxes.ts), and over which the host user's own programs reach the daemon.
# Tailscale's service addresses, 100.100.100.100 and fd7a:115c:a1e0::53, are no local address of the host, but its
# tailscaled answers there itself: DNS on port 53, and also its web client, which tells the device's name and tailnet
# without a login, and Taildrive. So each new connection of the host user's processes there is dropped too, except TCP
# and UDP to port 53; the host user's own programs lose the web client and Taildrive there too. Always, also without Tailscale on the host, which may come later.
# Matched by the host user's uid, not by pasta alone: a cgroup match is resolved when the rule loads, and the cgroup of
# the host user's Podman service is made anew at each of its starts, so the rule would stop matching unseen.
#
# on writes the ruleset to RULES (root's, mode 644; the setup checklist reads which uid it names) and the system unit
# UNIT, which loads it at boot before any user's services, and now; a drop-in for nftables.service loads it again
# after each start and reload of nftables.service, whose own ruleset may flush every table. Run again, also for another
# user, it replaces the loaded rules in one transaction and leaves a running unit running: its stop would delete the
# table, and a connection a box opened before the next start would outlive it (the rules match new ones only). When
# the load fails, the old rules and their file stay as they were, and on says so. off stops and removes the unit, the drop-in, the table and the file. check says in one sentence whether the guard is on: the unit
# active and, as root, the table loaded. Every refusal prints one sentence on stderr and exits 78.
main() {
  set -eu
  umask 022
  # The unit's name; its runtime folder /run/$name and RULES are where the setup checklist looks
  # (NET_GUARD_PATHS in server/net-guard-reader.mjs; test/net-guard.test.ts compares them).
  name=paseo-box-net-guard
  unit=$name.service
  table=paseo_box_net_guard
  rules=/etc/paseo-box/net-guard.nft
  unit_file=/etc/systemd/system/$unit
  drop_in=/etc/systemd/system/nftables.service.d/$name.conf

  command=${1:-}
  [ $# -gt 0 ] && shift
  case "$command" in
    on) on "$@" ;;
    off) [ $# -eq 0 ] || refuse "net-guard.sh off takes no arguments; nothing was changed." && off ;;
    check) [ $# -eq 0 ] || refuse "net-guard.sh check takes no arguments." && check ;;
    *) refuse "Use: net-guard.sh on --user <name> | off | check" ;;
  esac
}

refuse() {
  printf '%s\n' "Box mode network guard: $1" >&2
  exit 78
}

as_root() {
  [ "$(id -u)" -eq 0 ] || refuse "run it as root (sudo); nothing was changed."
}

nft_path() {
  nft=$(command -v nft) || refuse "nft is not on the PATH; install nftables; nothing was changed."
  case "$nft" in
    /*) ;;
    *) refuse "nft is not a program on the PATH; nothing was changed." ;;
  esac
  command -v systemctl > /dev/null || refuse "systemctl is not on the PATH; nothing was changed."
}

on() {
  [ $# -eq 2 ] && [ "$1" = --user ] || refuse "Use: net-guard.sh on --user <name>; nothing was changed."
  as_root
  nft_path
  uid=$(id -u -- "$2" 2> /dev/null) || refuse "there is no user $2; nothing was changed."
  [ "$uid" -ne 0 ] || refuse "the host user must not be root: box mode runs rootless Podman; nothing was changed."

  # The ruleset loads in one go and replaces an older one: `table` makes it when missing, `delete` removes it.
  ruleset="table inet $table
delete table inet $table
table inet $table {
  chain tailscale {
    tcp dport 53 return
    udp dport 53 return
    reject
  }
  chain output {
    type filter hook output priority 0; policy accept;
    meta skuid $uid ct state new fib daddr type local ip daddr != 127.0.0.0/8 reject
    meta skuid $uid ct state new fib daddr type local ip6 daddr != ::1 reject
    meta skuid $uid ct state new ip daddr 100.100.100.100 jump tailscale
    meta skuid $uid ct state new ip6 daddr fd7a:115c:a1e0::53 jump tailscale
  }
}"
  # Checked before anything is written: a kernel or nft without one of these refuses the whole ruleset.
  printf '%s\n' "$ruleset" | "$nft" --check -f - || refuse "nft does not take the rule on this host (see above); nothing was changed."

  # All three files are written beside their places first, so a write that fails changes no rule and no unit.
  mkdir -p "$(dirname "$rules")" "$(dirname "$drop_in")"
  printf '%s\n' "# Box mode's network guard for user $2 (uid $uid), written by net-guard.sh." "$ruleset" > "$rules.new"
  chmod 644 "$rules.new"
  cat > "$unit_file.new" << UNIT
# Box mode's network guard, written by net-guard.sh (docs/setup.md, "Box mode: the network guard").
[Unit]
Description=Paseo box mode: network guard (boxes reach no address of the host, only DNS at Tailscale's)
# Loaded before any user's manager (user@.service starts after systemd-user-sessions.service), so no lingering
# user's box starts first; stopped with nftables.service, whose stop flushes the ruleset.
After=nftables.service
Before=systemd-user-sessions.service
PartOf=nftables.service

[Service]
Type=oneshot
RemainAfterExit=yes
# /run/$name, which systemd keeps exactly while the unit is active: the daemon reads it, as it cannot ask systemd.
RuntimeDirectory=$name
RuntimeDirectoryMode=0755
ExecStart=$nft -f $rules
ExecReload=-$nft -f $rules
ExecStop=-$nft delete table inet $table

[Install]
WantedBy=multi-user.target
UNIT
  chmod 644 "$unit_file.new"
  # A start or reload of nftables.service may flush every table while this unit stays active: load the rule after it.
  cat > "$drop_in.new" << DROPIN
# Box mode's network guard, written by net-guard.sh: its rule again after nftables.service loads its own. A failure
# (the leading -) never fails nftables.service; the setup checklist reads the guard unit.
[Service]
ExecStartPost=-$nft -f $rules
ExecReload=-$nft -f $rules
DROPIN
  chmod 644 "$drop_in.new"
  # Loaded here, not by the unit: a restart would delete the table first, and a reload hides a failure (the leading - of
  # ExecReload). Before the rules file is in place, which names the user of the rules in force.
  if ! "$nft" -f "$rules.new"; then
    rm -f "$rules.new" "$unit_file.new" "$drop_in.new"
    rmdir "$(dirname "$rules")" "$(dirname "$drop_in")" 2> /dev/null || true
    refuse "nft did not load the rules (see above); rules loaded before stay in force; nothing was changed."
  fi
  mv -f "$rules.new" "$rules"
  mv -f "$unit_file.new" "$unit_file"
  mv -f "$drop_in.new" "$drop_in"
  systemctl daemon-reload
  systemctl enable --quiet "$unit"
  # Does nothing while the unit is active, so it does not make a runtime folder removed by hand again: the daemon would
  # take the guard for off. systemd removes the folder at the unit's stop, whoever made it.
  systemctl start "$unit"
  [ -d "/run/$name" ] || mkdir "/run/$name"
  check
}

off() {
  as_root
  nft=$(command -v nft) || nft=
  if [ -f "$unit_file" ] || [ -f "$drop_in" ]; then
    systemctl disable --now --quiet "$unit" || true
    rm -f "$unit_file" "$drop_in"
    rmdir "$(dirname "$drop_in")" 2> /dev/null || true
    systemctl daemon-reload
  fi
  [ -z "$nft" ] || "$nft" delete table inet "$table" 2> /dev/null || true
  rm -f "$rules"
  rmdir "$(dirname "$rules")" 2> /dev/null || true
  echo "Box mode network guard: off; boxes reach the host's addresses again."
}

check() {
  if ! systemctl is-active --quiet "$unit"; then
    echo "Box mode network guard: off (the unit $unit is not active)."
    exit 1
  fi
  if [ "$(id -u)" -eq 0 ]; then
    nft_path
    if ! "$nft" list table inet "$table" > /dev/null 2>&1; then
      echo "Box mode network guard: off (the unit is active, but the table $table is not loaded: systemctl restart $unit)."
      exit 1
    fi
  fi
  echo "Box mode network guard: on."
}

main "$@"
