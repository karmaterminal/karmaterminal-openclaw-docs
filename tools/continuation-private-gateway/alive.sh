# shellcheck shell=bash
# alive PID NAMESPACE [PROC]: is the process namespace of a case still alive? Prints yes, no or
# unknown. PID is the namespace's first process. The kernel kills everything in a process namespace
# when its first process ends, and that process stays until all the others are gone
# (pid_namespaces(7)). So the namespace is empty exactly when its first process is gone.
# The namespace number alone won't do: the kernel gives it to a new sandbox straight away.
alive() {
  local pid=$1 ns=$2 proc=${3:-/proc} p link key value rest
  if ! [[ $pid =~ ^[0-9]+$ && $ns =~ ^[0-9]+$ ]] || [ ! -e "$proc/self" ]; then
    echo unknown
    return
  fi
  p=$proc/$pid
  while read -r key value rest; do
    # Dead, another user's, or in no nested namespace: not the process we started.
    case $key in
      State:) [[ $value != [ZX] ]] || { echo no; return; } ;;
      Uid:) [ -z "$value" ] || [ "$value" = "$UID" ] || { echo no; return; } ;;
      NSpid:) [ -z "$value" ] || [ -n "$rest" ] || { echo no; return; } ;;
    esac
  done 2>/dev/null <"$p/status"
  link=$(readlink "$p/ns/pid" 2>/dev/null)
  if [ "$link" = "pid:[$ns]" ]; then
    echo yes
  elif [[ $link = pid:\[*\] ]] || [ ! -e "$p" ]; then
    echo no
  else
    echo unknown
  fi
}
