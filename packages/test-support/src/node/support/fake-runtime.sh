#!/bin/sh
# A stand-in for `docker`/`podman` in the worker's tests: it takes the arguments the container
# backend gives a runtime, writes each call down, and runs a container's command right here on the
# machine. A container's mounts are at their own paths, so a program that reads them finds them.
# It isolates nothing, which is what makes it runnable where no runtime is.
log="${FAKE_RUNTIME_LOG:?}"
printf '%s\n' "$*" >> "$log"
case "$1" in
  info) exit 0 ;;
  # No container outlives the call that ran it here: none is listed, but for the images a test says
  # have one, a line each in `$log.used`.
  ps)
    case "$*" in *--format*) [ ! -f "$log.used" ] || cat "$log.used" ;; esac
    exit 0
    ;;
  rm) exit 0 ;;
  # An image is there once it was built under its own tag, as a real runtime keeps it; one removed
  # is gone. `images` lists what is there, a fixed size and time beside each.
  image)
    case "$2" in
      rm)
        [ -f "$log.built" ] && grep -qxF "$3" "$log.built" || { echo "no such image: $3" >&2; exit 1; }
        grep -vxF "$3" "$log.built" > "$log.built.next"; mv "$log.built.next" "$log.built"; exit 0 ;;
      *) [ -f "$log.built" ] && grep -qxF "$3" "$log.built" && exit 0 || exit 1 ;;
    esac
    ;;
  images)
    if [ -f "$log.built" ]; then
      while IFS= read -r tag; do printf '%s\t12MB\t2026-12-21 10:00:00\t\n' "$tag"; done < "$log.built"
    fi
    exit 0
    ;;
  build) printf '%s\n' "$3" >> "$log.built"; echo "built $3"; exit 0 ;;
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
