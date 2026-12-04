# Non-interactive Bash/niubash startup, installed through the process BASH_ENV.
# No eval, PATH changes, filesystem writes, or command argument rewriting.
# Guard only the previous initializer. A nested niubash script may share $$
# but still needs its own curl functions; never return before defining them.
if [ "${NUL_GUARD_INIT_RUNNING:-}" != "$$" ]; then
  export NUL_GUARD_INIT_RUNNING=$$
  if [ -n "${NUL_GUARD_PREVIOUS_BASH_ENV:-}" ]; then
    if [ -f "$NUL_GUARD_PREVIOUS_BASH_ENV" ]; then
      . "$NUL_GUARD_PREVIOUS_BASH_ENV"
    else
      printf '%s\n' 'dsh-nul-guard: previous BASH_ENV is no longer readable' >&2
    fi
  fi
  unset NUL_GUARD_INIT_RUNNING
fi

# A preceding init may define aliases. Remove only these two before functions.
unalias curl curl.exe 2>/dev/null || :
curl() {
  if [ -z "${NUL_GUARD_NATIVE_CURL:-}" ]; then
    printf '%s\n' 'dsh-nul-guard: native curl path is unavailable' >&2
    return 127
  fi
  command "$NUL_GUARD_NATIVE_CURL" "$@"
}
function curl.exe() {
  if [ -z "${NUL_GUARD_NATIVE_CURL:-}" ]; then
    printf '%s\n' 'dsh-nul-guard: native curl path is unavailable' >&2
    return 127
  fi
  command "$NUL_GUARD_NATIVE_CURL" "$@"
}
