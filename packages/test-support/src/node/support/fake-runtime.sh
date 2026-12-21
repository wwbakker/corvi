#!/bin/sh
# A stand-in for `docker`/`podman` in the worker's tests: it takes the arguments the container
# backend gives a runtime, writes each call down, and runs a container's command right here on the
# machine. A container's mounts are at their own paths, so a program that reads them finds them.
# It isolates nothing, which is what makes it runnable where no runtime is.
log="${FAKE_RUNTIME_LOG:?}"
printf '%s\n' "$*" >> "$log"
case "$1" in
  info) exit 0 ;;
  ps) exit 0 ;;
  rm) exit 0 ;;
  image) [ -f "$log.built" ] && exit 0 || exit 1 ;;
  build) : > "$log.built"; echo "built $3"; exit 0 ;;
  exec)
    shift 2
    exec "$@"
    ;;
  run)
    shift
    workdir=.
    while [ $# -gt 0 ]; do
      case "$1" in
        --rm|--interactive|--tty|--init|--userns=*) shift ;;
        --workdir) workdir="$2"; shift 2 ;;
        --env)
          case "$2" in
            *=*) export "$2" ;;
          esac
          shift 2
          ;;
        --name|--label|--user|--volume|--publish) shift 2 ;;
        *) break ;;
      esac
    done
    # The image, then the command.
    shift
    cd "$workdir" || exit 125
    exec "$@"
    ;;
esac
exit 64
