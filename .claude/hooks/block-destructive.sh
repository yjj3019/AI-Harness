#!/usr/bin/env bash
# PreToolUse(Bash) guardrail: deny a short list of destructive commands.
# Pattern matching is a guardrail, not a security boundary. Variants can slip through.
# Fail-closed: if jq is missing or the input is unparsable, the command is denied.

set -u
# Byte-wise string handling: the lexers below index the text one character at a time, which is far slower in a
# multibyte locale, and a long commit message used to reach the 10 s hook timeout. Every character they act on
# is ASCII, and other bytes are copied through unchanged.
export LC_ALL=C

command -v jq >/dev/null 2>&1 || { echo "Blocked by .claude/hooks/block-destructive.sh: jq is required (install: winget install jqlang.jq | apt install jq | brew install jq)" >&2; exit 2; }

input=$(cat)
[ -n "$input" ] || { echo "Blocked by .claude/hooks/block-destructive.sh: empty hook input" >&2; exit 2; }
# Windows jq's text-mode stdout can duplicate CR in embedded CRLF JSON strings.
# Normalize doubled and ordinary CRLF to LF before lexing Bash continuations.
cmd=$(printf '%s' "$input" | jq -r '.tool_input.command // empty' 2>/dev/null) || { echo "Blocked by .claude/hooks/block-destructive.sh: invalid hook input" >&2; exit 2; }
# A command this long cannot be lexed inside the hook time limit; a hook that times out lets the call through
# unless the host is told to block on failure, so refuse the text itself (bytes, LC_ALL=C).
[ "${#cmd}" -le 32768 ] || { echo "Blocked by .claude/hooks/block-destructive.sh: command text longer than 32 KB cannot be inspected within the hook time limit" >&2; exit 2; }
cmd=${cmd//$'\r\r\n'/$'\n'}
cmd=${cmd//$'\r\n'/$'\n'}
[ -n "$cmd" ] || exit 0

deny() {
  echo "Blocked by .claude/hooks/block-destructive.sh: $1. Ask the user to run it or approve it explicitly." >&2
  exit 2
}

# A small lexical guard, NOT a shell parser: group literal words/quotes/escapes and scope
# rm/chmod predicates to one simple command. Never eval or execute the supplied text.
# No expansion, aliases/functions, heredocs or path resolution. Command substitutions and the script of
# `sh -c` / `eval` are scanned as commands of their own (see collect_substitutions); variables, aliases and
# xargs can still evade this guard (or cause false positives); host permissions are required.
# Fold "name/.." pairs of a literal path: "docs/../.git" is ".git" and "build/.." is the working directory.
# A component that is a variable, a "~", a drive ("C:") or a glob is not a plain name and is left alone. The text is
# split with word splitting on "/", not `read`, so a newline stays part of its component. The kept components live in
# one string (no arrays: bash 3.2 on macOS mishandled both `unset` and slices of arrays here); a component never holds
# a "/", so the last one is `${stack##*/}` and popping is `${stack%/*}`.
fold_dotdot() {
  local p=$1 lead= part last stack=
  [[ $p == /* ]] && lead=/
  local IFS=/
  set -f
  for part in $p; do
    last=${stack##*/}
    if [ "$part" = .. ] && [ -n "$stack" ] && [[ "$last" != .. && "$last" != . && "$last" != '~'* && "$last" != '$'* && "$last" != *: && "$last" != '*' ]]; then
      if [[ $stack == */* ]]; then stack=${stack%/*}; else stack=; fi
    elif [ -n "$part" ]; then
      stack+=${stack:+/}$part
    fi
  done
  set +f
  if [ -z "$stack" ] && [ -z "$lead" ]; then stack=.; fi
  printf '%s%s' "$lead" "$stack"
}
# Folding only adds a spelling to check: what was refused as written (`/bin/../tmp/x`, where /bin may be a link
# to /usr/bin) stays refused.
protected_rm_target() {
  local target=${1//\\//}
  protected_rm_target_form "$target" && return 0
  [[ "$target" == *..* ]] || return 1
  protected_rm_target_form "$(fold_dotdot "$target")"
}
protected_rm_target_form() {
  local target=$1
  # Normalize drive-root separators for the lexical matcher, then check the protected roots.
  target=${target//\\//}
  while [[ "$target" != / && "$target" == */ ]]; do target=${target%/}; done
  # A leading ./ or ../ aliases the same entries: `rm -rf ./*` and `rm -rf ../*`
  # must hit the `*` branch that bare `*` hits.
  while [[ "$target" == ./* || "$target" == ../* ]]; do
    target=${target#./}; target=${target#../}
  done
  case "$target" in
    /|/\*|'~'|'$HOME'|'${HOME}'|'$PWD'|'${PWD}'|.|..|\*) return 0 ;;
    # Every hidden entry, including .git: `rm -rf .*`, `.?*`, `.??*`, `.[!.]*`, `.[^.]*`.
    '.*'|'.?*'|'.??*'|'.[!.]*'|'.[^.]*') return 0 ;;
    # The repository's own history and configuration (`rm -rf .git`, `rm -rf ./.git`) and everything inside
    # it (`rm -rf .git/*`, `rm -rf .git/objects`). A nested repository (src/.git) is not this one.
    .git|.git/*) return 0 ;;
    '~/'*|'$HOME/'*|'${HOME}/'*|'$PWD/'*|'${PWD}/'*|'$USERPROFILE'|'${USERPROFILE}'|'$USERPROFILE/'*|'${USERPROFILE}/'*) return 0 ;;
    # Windows user profiles as written on native Windows and through MSYS drive mounts.
    [A-Za-z]:|[A-Za-z]:/*|[A-Za-z]:/Windows|[A-Za-z]:/Windows/*|[A-Za-z]:/Program\ Files|[A-Za-z]:/Program\ Files/*|[A-Za-z]:/ProgramData|[A-Za-z]:/ProgramData/*) return 0 ;;
    [A-Za-z]:/[Uu][Ss][Ee][Rr][Ss]|[A-Za-z]:/[Uu][Ss][Ee][Rr][Ss]/*|/[A-Za-z]|/[A-Za-z]/*) return 0 ;;

    # Explicit protected roots include descendants; /tmp/build remains allowed.
    /bin/*|/sbin/*|/boot/*|/dev/*|/etc/*|/home/*|/root/*|/usr/*|/var/*|/lib/*|/lib64/*|/opt/*|/srv/*|/proc/*|/sys/*|/run/*|/mnt/*|/media/*) return 0 ;;
  esac
  # A bare name with a literal leading dot and a glob that can expand to `.git`: `.g*`, `.gi?`, `.[g]it`.
  if [[ "$target" != */* && "$target" == .* && "$target" == *[*?[]* ]] && [[ .git == $target ]]; then return 0; fi
  if [[ "$target" != */* && "$target" == '.{'*git*'}' ]]; then return 0; fi   # `.{git,x}`
  [[ "$target" =~ ^/[A-Za-z0-9._-]+$ ]]
}
# Git accepts any unambiguous prefix of a long option (`git reset --har`, `git clean --forc`, `git push --mirr`),
# so an exact comparison with the full spelling is not enough. opt_is <word> <full option> <minimum length>.
opt_is() {
  [[ ${#1} -ge $3 && "$2" == "$1"* ]]
}
# Reading a secret file through the shell. The host `Read` deny rule only covers the Read tool, so
# `cat .env` was an open path to the same bytes. Lexical guard: a reader/copy command whose argument is a
# `.env` or `.env.<name>` path (templates such as .env.example are fine). Variables, aliases and
# interpreters can evade it; it narrows the easy path, host permissions remain the real boundary.
# Index (cmd_i) of the command word after literal wrappers and their options: `sudo -n rm`, `env A=1 rm`,
# `A=1 rm`, `time rm`, `nohup rm`, `nice -n 5 rm`, `timeout 5 rm`, after shell reserved words that can stand
# in front of a command (`then rm`, `do rm`, `{ rm`, `! rm`) and after a leading redirection (`2>/dev/null rm`).
# Without this a wrapper in front of rm, git or cat hid the command from every check below. Lexical only: the
# value of an option is skipped for the common options listed here; other wrappers (xargs, aliases) still evade it.
cmd_i=0
re_redir_only='^[0-9]*(>>?|<)$'
re_redir_word='^[0-9]*[<>]'
re_digits='^[0-9]+$'
re_redir_only_in='^[0-9]*<$'            # `< file`: the file is the next word
re_redir_in_file='^[0-9]*<([^<&(].*)$'  # `<file`, not `<<` (heredoc, here-string) or `<&` / `<(`
command_index() {
  local i=0 w re_assign='^[A-Za-z_][A-Za-z0-9_]*='
  while :; do
    w=${words[$i]:-}
    if [[ "$w" =~ $re_assign ]]; then i=$((i + 1)); continue; fi   # NAME=value prefix
    case "$w" in
      '{'|'!'|then|do|else|elif|if|while|until) i=$((i + 1)); continue ;;   # reserved words before a command
    esac
    if [[ "$w" =~ $re_redir_only ]]; then i=$((i + 2)); continue; fi   # `> file cmd`
    # `2>/dev/null cmd`, and the digit left behind when `2>&1 cmd` is split at the ampersand
    if [[ "$w" =~ $re_redir_word || "$w" =~ $re_digits ]]; then i=$((i + 1)); continue; fi
    w=${w##*/}
    case "$w" in
      sudo|doas)
        i=$((i + 1))
        while [[ "${words[$i]:-}" == -* ]]; do
          case "${words[$i]}" in
            --) i=$((i + 1)); break ;;
            --user|--group|--host|--prompt|--chdir|--chroot|--role|--type|--other-user|--close-from|--command-timeout) i=$((i + 2)) ;;
            --*) i=$((i + 1)) ;;
            -[ughpCDRTUrt]) i=$((i + 2)) ;;
            *) # A bundle of flags that ends in a value option takes the next word (-nu root); an attached
               # value (-uroot) does not.
               if [[ "${words[$i]}" =~ ^-[AbBEeHiKklnNPSsVv]+[ughpCDRTUrt]$ ]]; then i=$((i + 2)); else i=$((i + 1)); fi ;;
          esac
        done ;;
      env)
        i=$((i + 1))
        while [[ "${words[$i]:-}" == -* || "${words[$i]:-}" =~ $re_assign ]]; do
          case "${words[$i]}" in -u|-C|-S) i=$((i + 2)) ;; *) i=$((i + 1)) ;; esac
        done ;;
      nice|ionice)
        i=$((i + 1))
        while [[ "${words[$i]:-}" == -* ]]; do
          case "${words[$i]}" in -n|-c|-p) i=$((i + 2)) ;; *) i=$((i + 1)) ;; esac
        done ;;
      timeout)
        i=$((i + 1))
        while [[ "${words[$i]:-}" == -* ]]; do
          case "${words[$i]}" in -s|-k|--signal|--kill-after) i=$((i + 2)) ;; *) i=$((i + 1)) ;; esac
        done
        i=$((i + 1)) ;;   # the duration
      time)
        i=$((i + 1))
        while [[ "${words[$i]:-}" == -* ]]; do
          case "${words[$i]}" in -o|-f|--output|--format) i=$((i + 2)) ;; *) i=$((i + 1)) ;; esac
        done ;;
      command|builtin|exec|nohup|setsid)
        i=$((i + 1))
        while [[ "${words[$i]:-}" == -* ]]; do
          case "${words[$i]}" in
            # `command -v name` looks a name up; nothing is run, so there is no command word to check.
            -v|-V) if [[ "$w" == command ]]; then i=${#words[@]}; break; fi; i=$((i + 1)) ;;
            -a) i=$((i + 2)) ;;
            *) i=$((i + 1)) ;;
          esac
        done ;;
      *) break ;;
    esac
  done
  cmd_i=$i
}
env_read_guard() {
  local i=0 name word first tail pattern_cmd=0 pattern_seen=0 is_pattern prev=''
  [ "${#words[@]}" -gt 0 ] || return 0
  command_index; i=$cmd_i
  name=${words[$i]:-}; name=${name##*/}
  shopt -s nocasematch
  # An input redirect names the file for any command: `wc -l < .env`, `< .env cat`, `$(<.env)` (a substitution body
  # is scanned as text of its own, so it arrives here as the word `<.env`). Here-strings (`<<<`) are not files.
  local src redirect_i
  for ((redirect_i=0; redirect_i<${#words[@]}; redirect_i++)); do
    word=${words[$redirect_i]}; src=''
    if [[ "$word" =~ $re_redir_only_in ]]; then src=${words[$((redirect_i + 1))]:-}
    elif [[ "$word" =~ $re_redir_in_file ]]; then src=${BASH_REMATCH[1]}
    fi
    [ -n "$src" ] || continue
    src=${src//\\//}; tail=${src##*/}
    case "$tail" in
      .env|.env.*)
        case "$tail" in
          *.example|*.sample|*.template|*.dist|*.tpl) ;;
          *) shopt -u nocasematch; deny "reading an environment secrets file through the shell" ;;
        esac ;;
    esac
  done
  case "$name" in
    # These take a pattern or script before the files: `grep 'KEY=.*' file` names no dot file.
    grep|egrep|fgrep|rg|sed|awk|gawk|select-string|sls) pattern_cmd=1 ;;
    cat|bat|less|more|head|tail|cut|sort|uniq|tr|od|xxd|hexdump|strings|base64|nl|tac|rev|diff|cmp|source|.|cp|mv|ln|copy|type|gc|get-content|more.com) ;;
    # Commands that copy the bytes somewhere else: archives, raw copies and uploads (`curl -F f=@.env`).
    tar|zip|7z|gzip|bzip2|xz|zstd|dd|scp|sftp|rsync|curl|wget|nc|ncat|paste|tee|split|install|openssl|gpg) ;;
    *) shopt -u nocasematch; return 0 ;;
  esac
  for ((i=i + 1; i<${#words[@]}; i++)); do
    word=${words[$i]}
    # An exclusion names what is left out (`tar --exclude=.env`, `rsync --exclude '.*'`), not what is read.
    case "$word" in
      --exclude=*|--exclude-dir=*) prev=$word; continue ;;
      --exclude|--exclude-dir) prev=$word; i=$((i + 1)); continue ;;
    esac
    # The pattern argument of grep, sed and awk (the first operand, or the value of -e) is not a path, so the
    # wildcard check below skips it. A literal secrets file name is still refused there.
    is_pattern=0
    if [ "$pattern_cmd" -eq 1 ]; then
      if [[ "$prev" == -e || "$prev" == --regexp || "$prev" == --expression ]]; then is_pattern=1; pattern_seen=1
      elif [ "$pattern_seen" -eq 0 ] && [[ "$word" != -* ]]; then is_pattern=1; pattern_seen=1
      fi
    fi
    prev=$word
    # The path may follow `<`, `name=` (--file=, if=, -F f=@...) or `@` (curl uploads, scp user@host:path).
    word=${word//\\//}; word=${word#<}; word=${word##*=}; word=${word##*@}
    tail=${word##*/}
    case "$tail" in
      .env|.env.*)
        case "$tail" in
          *.example|*.sample|*.template|*.dist|*.tpl) ;;
          *) shopt -u nocasematch; deny "reading an environment secrets file through the shell" ;;
        esac ;;
      .*[*?[]*)
        # A wildcard that the shell can expand to the secrets file (`cat .env*`, `cat .en?`, `cat .e*`).
        # The word is used as a pattern here, never executed. A pattern must start with a literal dot to
        # match a dot file, so `cat *` is not affected.
        if [ "$is_pattern" -eq 0 ] && [[ .env == $tail || .env.local == $tail || .env.production == $tail ]]; then
          shopt -u nocasematch; deny "a wildcard that expands to an environment secrets file"
        fi ;;
    esac
  done
  shopt -u nocasematch
  return 0
}
# `find <root> ... -delete` (or `-exec rm`) is a recursive delete. It is refused on a broad root, and on the
# working directory when no name, path, time or size test narrows it (`find . -name '*.o' -delete` stays allowed).
check_find() { # check_find <index of the find word>
  local j=$(($1 + 1)) w base roots=0 broad_root=0 cwd_root=0 has_delete=0 has_filter=0 expr=0
  while [ "$j" -lt "${#words[@]}" ]; do
    w=${words[$j]}
    if [ "$expr" -eq 0 ]; then
      case "$w" in
        -H|-L|-P|-O*) j=$((j + 1)); continue ;;
        -D) j=$((j + 2)); continue ;;
        -*|'('|'!') expr=1 ;;
        *)
          roots=$((roots + 1))
          if protected_rm_target "$w"; then
            base=${w//\\//}
            while [[ "$base" != / && "$base" == */ ]]; do base=${base%/}; done
            while [[ "$base" == ./* ]]; do base=${base#./}; done
            case "$base" in .|\*|'$PWD'|'${PWD}') cwd_root=1 ;; *) broad_root=1 ;; esac
          fi
          j=$((j + 1)); continue ;;
      esac
    fi
    case "$w" in
      -delete) has_delete=1 ;;
      -exec|-execdir|-ok|-okdir)
        base=${words[$((j + 1))]:-}; base=${base##*/}
        case "$base" in rm|rmdir|shred|unlink) has_delete=1 ;; esac ;;
      -name|-iname|-path|-ipath|-wholename|-iwholename|-regex|-iregex|-newer*|-mtime|-mmin|-ctime|-cmin|-atime|-amin|-size|-user|-group|-perm|-empty|-lname|-samefile|-inum) has_filter=1 ;;
    esac
    j=$((j + 1))
  done
  [ "$roots" -gt 0 ] || cwd_root=1
  [ "$has_delete" -eq 1 ] || return 0
  if [ "$broad_root" -eq 1 ]; then deny "find with a delete action on a broad target"; fi
  if [ "$cwd_root" -eq 1 ] && [ "$has_filter" -eq 0 ]; then deny "find with an unfiltered delete action on the working directory"; fi
  return 0
}
# Text that the shell would run as a command of its own: the bodies of $( ... ) and ` ... `, and the script
# given to `sh -c` or `eval`. Each entry is scanned like the command itself.
subst_bodies=()
re_dash_c='^-[a-zA-Z]*c$'
re_dd_dev='^of=/dev/(sd|hd|vd|xvd|nvme|mmcblk|loop|md|dm-|mapper|sr)'
check_simple_command() {
  local i=0 j name recursive=0 broad=0 end_options=0 mode='' word git_subcommand='' skip_value=0 push_option=0
  [ "${#words[@]}" -gt 0 ] || return 0
  env_read_guard
  # Literal wrappers and their common options are skipped (see command_index).
  command_index; i=$cmd_i
  name=${words[$i]:-}; name=${name##*/}
  case "$name" in
    sh|bash|zsh|dash|ksh|fish)
      # `bash -c "rm -rf ~"`: the script is one quoted word here, so it is queued and scanned as a command.
      for ((j=i + 1; j<${#words[@]}; j++)); do
        word=${words[$j]}
        if [[ "$word" == -o || "$word" == -O || "$word" == +o || "$word" == +O || "$word" == --rcfile || "$word" == --init-file ]]; then j=$((j + 1)); continue; fi
        if [[ "$word" =~ $re_dash_c ]]; then
          if [ -n "${words[$((j + 1))]:-}" ]; then subst_bodies+=("${words[$((j + 1))]}"); fi
          break
        fi
        [[ "$word" == -* ]] || break
      done
      return 0 ;;
    eval)
      if [ "$((i + 1))" -lt "${#words[@]}" ]; then subst_bodies+=("${words[*]:$((i + 1))}"); fi
      return 0 ;;
    shred|mkfs|mkfs.*) deny "raw disk write or filesystem creation" ;;
    dd)
      for ((j=i + 1; j<${#words[@]}; j++)); do
        if [[ "${words[$j]}" =~ $re_dd_dev ]]; then deny "raw disk write or filesystem creation"; fi
      done
      return 0 ;;
    find) check_find "$i"; return 0 ;;
  esac
  if [[ "$name" == git ]]; then
    # Recognize git global options that precede subcommand, including `git -C dir push`.
    # This remains lexical matching; it does not interpret aliases, env wrappers, or shell expansion.
    for ((i=i + 1; i<${#words[@]}; i++)); do
      word=${words[$i]}
      if [[ "$skip_value" == 1 ]]; then skip_value=0; continue; fi
      case "$word" in
        -C|-c|--git-dir|--work-tree|--namespace|--exec-path|--config-env) skip_value=1; continue ;;
        --git-dir=*|--work-tree=*|--namespace=*|--exec-path=*|--config-env=*) continue ;;
        -*) continue ;;
        *) git_subcommand=$word; break ;;
      esac
    done
    if [[ "$git_subcommand" == reset ]]; then
      # Same option-aware parse as push: `git -C dir reset --hard` must not bypass the check.
      # `--har` and `--ha` are accepted by git as `--hard`.
      for ((i=i + 1; i<${#words[@]}; i++)); do
        if opt_is "${words[$i]}" --hard 3; then deny "git reset --hard"; fi
      done
    fi
    if [[ "$git_subcommand" == clean ]]; then
      # `git clean -f` deletes untracked files for good (local notes, unstaged work). A dry run stays allowed.
      local clean_force=0 clean_dry=0
      for ((i=i + 1; i<${#words[@]}; i++)); do
        word=${words[$i]}
        case "$word" in
          --) break ;;   # pathspecs follow; `-notes` after it is a path, not a dry-run flag
          --*)
            # Abbreviated long options count too: `--forc` is --force and `--dry` is --dry-run.
            if opt_is "$word" --force 3; then clean_force=1; elif opt_is "$word" --dry-run 3; then clean_dry=1; fi ;;
          -*) [[ "$word" == *f* ]] && clean_force=1; [[ "$word" == *n* ]] && clean_dry=1 ;;
        esac
      done
      if [[ "$clean_force" -eq 1 && "$clean_dry" -eq 0 ]]; then deny "git clean -f (deletes untracked files)"; fi
    fi
    if [[ "$git_subcommand" == push ]]; then
      push_option=1
      for ((i=i + 1; i<${#words[@]}; i++)); do
        word=${words[$i]}
        case "$word" in
          --) push_option=0; continue ;;
          --force|-f) deny "git force push" ;;
          --force-with-lease*) continue ;;
          --*)
            # `--mirr` is accepted by git as `--mirror`. (An abbreviated `--forc` is ambiguous and git rejects it.)
            if opt_is "$word" --mirror 3; then deny "git push --mirror (overwrites and deletes remote refs)"; fi
            continue ;;
          -*) [[ "$word" == *f* || "$word" == *F* ]] && deny "git force push" ;;
          *)
            if [[ "$push_option" == 1 && "$word" == +* ]]; then
              deny "git force push refspec"
            fi
            ;;
        esac
      done
    fi
    return 0
  fi
  [[ "$name" == rm || "$name" == chmod ]] || return 0
  i=$((i + 1))
  for ((; i < ${#words[@]}; i++)); do
    word=${words[$i]}
    if [ "$end_options" -eq 0 ] && [[ "$word" == -- ]]; then
      end_options=1; continue
    fi
    if [ "$end_options" -eq 0 ] && [[ "$word" == -* ]]; then
      if [[ "$word" == --recursive || ( "$name" == rm && "$word" =~ ^-[a-zA-Z]*[rR][a-zA-Z]*$ ) ||
            ( "$name" == chmod && "$word" =~ ^-[a-zA-Z]*R[a-zA-Z]*$ ) ]]; then recursive=1; fi
      continue
    fi
    if [[ "$name" == rm ]]; then
      if protected_rm_target "$word"; then broad=1; fi
    elif [[ -z "$mode" ]]; then mode=$word
    fi
  done
  if [[ "$name" == rm && "$recursive" -eq 1 && "$broad" -eq 1 ]]; then deny "recursive rm on a broad target"; fi
  if [[ "$name" == chmod && "$recursive" -eq 1 && "$mode" =~ ^0?777$ ]]; then deny "recursive chmod 777"; fi
}
# Split one command text into simple commands and check each. `words` is shared with the checks above.
words=()
# Runs of characters that need no decision: the lexer copies a whole run at once (see scan_command).
re_run_sq="^[^']+"
re_run_dq='^[^"\]+'
re_run_plain='^[^[:space:];&|()<`'"'"'"\]+'
re_run_sub='^[^\'"'"'"`$]+'
scan_command() { # scan_command <text>
  local text=$1 word='' quote='' escaped=0 active=0 pos char next
  words=()
  for ((pos=0; pos<${#text}; pos++)); do
    char=${text:pos:1}
    if [ "$escaped" -eq 1 ]; then word+=$char; escaped=0; active=1; continue; fi
    if [[ "$quote" == '"' && "$char" == '\' ]]; then
      next=${text:pos+1:1}
      if [[ "$next" == $'\n' ]]; then pos=$((pos + 1)); continue; fi
      if [[ "$next" == '$' || "$next" == '`' || "$next" == '"' || "$next" == '\' ]]; then
        escaped=1; active=1; continue
      fi
      word+='\'; active=1; continue
    fi
    if [[ "$quote" == "'" ]]; then
      if [[ "$char" == "'" ]]; then quote=''
      elif [[ ${text:pos} =~ $re_run_sq ]]; then word+=${BASH_REMATCH[0]}; pos=$((pos + ${#BASH_REMATCH[0]} - 1))
      else word+=$char; fi
      continue
    fi
    if [[ "$char" == '\' ]]; then
      # Bash removes an unquoted/double-quoted backslash-newline pair before word splitting.
      # Do not activate an empty word; single-quoted text was handled above and stays literal.
      if [[ "${text:pos+1:1}" == $'\n' ]]; then pos=$((pos + 1)); continue; fi
      if [[ "$quote" == '' && ( "$word" =~ ^[A-Za-z]:$ || "$word" =~ ^[A-Za-z]:/ ) ]]; then
        word+='/'; active=1; continue
      fi
      escaped=1; active=1; continue
    fi
    if [[ "$quote" == '"' ]]; then
      if [[ "$char" == '"' ]]; then quote=''
      elif [[ ${text:pos} =~ $re_run_dq ]]; then word+=${BASH_REMATCH[0]}; pos=$((pos + ${#BASH_REMATCH[0]} - 1))
      else word+=$char; fi
      continue
    fi
    case "$char" in
      "'"|'"') quote=$char; active=1 ;;
      ' '|$'\t'|$'\r')
        if [ "$active" -eq 1 ]; then words+=("$word"); word=''; active=0; fi ;;
      '<')
        if [[ "${text:pos+1:1}" == '<' || ( $pos -gt 0 && "${text:pos-1:1}" == '<' ) ]]; then
          word+=$char; active=1   # `<<EOF`, `<<-EOF`, `<<<`: one word, skipped as a redirect like before
        else
          if [ "$active" -eq 1 ]; then words+=("$word"); word=''; fi
          words+=('<'); active=0
        fi ;;
      ';'|'&'|'|'|'('|')'|'`'|$'\n')
        if [ "$active" -eq 1 ]; then words+=("$word"); word=''; active=0; fi
        check_simple_command; words=() ;;
      *)
        if [[ ${text:pos} =~ $re_run_plain ]]; then word+=${BASH_REMATCH[0]}; pos=$((pos + ${#BASH_REMATCH[0]} - 1))
        else word+=$char; fi
        active=1 ;;
    esac
  done
  if [ "$active" -eq 1 ]; then words+=("$word"); fi
  check_simple_command
  words=()
}
# Collect the bodies of command substitutions. Inside double quotes the lexer above keeps `$(...)` as part of
# one word, so `echo "$(rm -rf ~)"` reached no check. Single-quoted text and escaped characters are literal and
# are skipped; `$((` arithmetic is not a command. Quoting inside a body is not interpreted while its end is
# searched, so an unbalanced parenthesis in a quoted string can cut a body short.
# With a second argument of 1 the text is heredoc text: quote characters are ordinary there (the shell runs
# a substitution that follows an apostrophe), so quote state is not tracked.
# Limit: text is otherwise read as shell words. An apostrophe in a comment, or in a heredoc other than the
# `$(cat <<EOF` form handled below, starts a quote for this reader and hides what follows it.
collect_substitutions() { # collect_substitutions <text> [1 = heredoc text, quotes are ordinary characters]
  local s=$1 n=${#1} p=0 q c start depth sq=0 dq=0 lit=${2:-0}
  # Unquoted heredoc text: the shell removes a backslash-newline (an odd run of backslashes, then a newline) before
  # it expands anything, so `$`, backslash-newline, `(cmd)` is a substitution. Join such lines first; a carriage
  # return before the newline is ignored on Cygwin and Git Bash. Joining where a shell does not only adds scanning.
  if [ "$lit" -eq 1 ]; then
    local out='' bs=0 nx
    while [ "$p" -lt "$n" ]; do
      c=${s:p:1}; nx=${s:p+1:1}
      if [[ "$c" == '\' ]]; then bs=$((bs + 1)); out+=$c; p=$((p + 1)); continue; fi
      if [ $((bs % 2)) -eq 1 ] && { [[ "$c" == $'\n' ]] || { [[ "$c" == $'\r' ]] && [[ "$nx" == $'\n' ]]; }; }; then
        out=${out%?}
        if [[ "$c" == $'\r' ]]; then p=$((p + 2)); else p=$((p + 1)); fi
        bs=0; continue
      fi
      bs=0; out+=$c; p=$((p + 1))
    done
    s=$out; n=${#s}; p=0
  fi
  while [ "$p" -lt "$n" ]; do
    c=${s:p:1}
    if [ "$sq" -eq 1 ]; then
      if [[ "$c" == "'" ]]; then sq=0; fi
      p=$((p + 1)); continue
    fi
    if [[ ${s:p} =~ $re_run_sub ]]; then p=$((p + ${#BASH_REMATCH[0]})); continue; fi
    case "$c" in
      '\') p=$((p + 2)); continue ;;
      "'") if [ "$dq" -eq 0 ] && [ "$lit" -eq 0 ]; then sq=1; fi ;;
      '"') if [ "$lit" -eq 0 ]; then dq=$((1 - dq)); fi ;;
      '`')
        start=$((p + 1)); q=$start
        while [ "$q" -lt "$n" ] && [[ "${s:q:1}" != '`' ]]; do
          if [[ "${s:q:1}" == '\' ]]; then q=$((q + 1)); fi
          q=$((q + 1))
        done
        subst_bodies+=("${s:start:q-start}")
        p=$((q + 1)); continue ;;
      '$')
        if [[ "${s:p+1:1}" == '(' && "${s:p+2:1}" != '(' ]]; then
          start=$((p + 2)); q=$start; depth=1
          while [ "$q" -lt "$n" ]; do
            case "${s:q:1}" in
              '\') q=$((q + 1)) ;;
              '(') depth=$((depth + 1)) ;;
              ')') depth=$((depth - 1)); if [ "$depth" -eq 0 ]; then break; fi ;;
            esac
            q=$((q + 1))
          done
          subst_bodies+=("${s:start:q-start}")
          p=$((q + 1)); continue
        fi ;;
    esac
    p=$((p + 1))
  done
}
scan_command "$cmd"
collect_substitutions "$cmd"
# Bodies can nest (and `sh -c` scripts can hold substitutions); the queue is bounded.
#
# `$(cat <<'EOF' ... EOF)` is the usual way to pass a commit message or a pull request body: the lines up to the
# terminator are text for cat, not commands, so they are not scanned (a message may name `rm -rf ~`). Only the
# exact form "cat, heredoc operator, delimiter, end of line" is treated this way; anything after the terminator
# is scanned. With an unquoted delimiter the shell still runs substitutions inside the text, so those are
# collected, with quote characters read as ordinary text (heredoc_text: the first line through the terminator).
# The text after the terminator is then collected a second time the same way for an unquoted delimiter, because
# the shell may not have ended the heredoc where this reader did (see below); a single-quoted substitution there is
# therefore denied too.
# The shell ends a heredoc at a line that equals the delimiter. Leading tabs are removed from that line only for
# the `<<-` operator. In an unquoted heredoc a backslash at the end of a line joins the next line first (observed
# with bash 5.3: a line holding only a backslash followed by EOF ends the heredoc; a carriage return after the
# backslash is ignored on Cygwin and Git Bash, and is data elsewhere), so a line counts as a terminator when it
# equals the delimiter on its own or joined with the lines it continues. Where the readings differ this ends the
# text early, which is the safe direction: what follows is scanned as commands, and for an unquoted heredoc its
# substitutions are collected with quote characters read as ordinary text as well.
re_cat_heredoc='^[[:space:]]*cat[[:space:]]*<<(-?)[[:space:]]*(["'"'"'\\]?)([A-Za-z_][A-Za-z0-9_]*)["'"'"']?[[:blank:]]*'$'\r''?$'
heredoc_rest=''
heredoc_text=''
strip_cat_heredoc() { # strip_cat_heredoc <body>; returns 0 and sets heredoc_rest/heredoc_text/heredoc_quoted when the form matches
  local body=$1 first rest raw line delim dash='' cont=0 acc='' t nb hit
  case "$body" in *$'\n'*) ;; *) return 1 ;; esac
  first=${body%%$'\n'*}
  [[ "$first" =~ $re_cat_heredoc ]] || return 1
  dash=${BASH_REMATCH[1]}
  heredoc_quoted=0; [ -n "${BASH_REMATCH[2]}" ] && heredoc_quoted=1
  delim=${BASH_REMATCH[3]}
  rest=${body#*$'\n'}
  heredoc_rest=''
  heredoc_text=$first
  while :; do
    raw=${rest%%$'\n'*}
    heredoc_text+=$'\n'$raw
    line=${raw%$'\r'}
    hit=0
    t=$line
    if [ -n "$dash" ]; then while [[ "$t" == $'\t'* ]]; do t=${t#$'\t'}; done; fi
    if [[ "$t" == "$delim" ]]; then hit=1; fi
    if [ "$hit" -eq 0 ] && [ "$cont" -eq 1 ]; then
      t=$acc$line
      if [ -n "$dash" ]; then while [[ "$t" == $'\t'* ]]; do t=${t#$'\t'}; done; fi
      if [[ "$t" == "$delim" ]]; then hit=1; fi
    fi
    if [ "$hit" -eq 1 ]; then
      case "$rest" in *$'\n'*) heredoc_rest=${rest#*$'\n'} ;; esac
      return 0
    fi
    cont=0
    if [ "$heredoc_quoted" -eq 0 ]; then
      t=$line; nb=0
      while [[ "$t" == *'\' ]]; do t=${t%'\'}; nb=$((nb + 1)); done
      if [ $((nb % 2)) -eq 1 ]; then
        cont=1; acc=$acc${line%'\'}
      else
        acc=''
      fi
    fi
    case "$rest" in *$'\n'*) rest=${rest#*$'\n'} ;; *) return 0 ;; esac
  done
}
heredoc_quoted=0
sb=0
while [ "$sb" -lt "${#subst_bodies[@]}" ] && [ "$sb" -lt 64 ]; do
  body=${subst_bodies[$sb]}
  sb=$((sb + 1))
  [ -n "$body" ] || continue
  if strip_cat_heredoc "$body"; then
    if [ -n "$heredoc_rest" ]; then scan_command "$heredoc_rest"; fi
    if [ "$heredoc_quoted" -eq 0 ]; then collect_substitutions "$heredoc_text" 1; fi
    if [ -n "$heredoc_rest" ]; then
      collect_substitutions "$heredoc_rest"
      if [ "$heredoc_quoted" -eq 0 ]; then collect_substitutions "$heredoc_rest" 1; fi
    fi
    continue
  fi
  scan_command "$body"
  collect_substitutions "$body"
done
if [ "${#subst_bodies[@]}" -gt 64 ]; then deny "more nested commands than this check can read (limit 64)"; fi

# Whole-command regex checks. They use bash [[ =~ ]] only (no external grep), so a PATH without grep
# cannot turn a deny into an allow.
re_push_force='git[[:space:]]+push([[:space:]]+[^;&|]*)?[[:space:]](--force|-[a-zA-Z]*f[a-zA-Z]*)([[:space:]]|$)'
re_reset_hard='git[[:space:]]+(-[^[:space:]]+[[:space:]]+([^-[:space:]][^[:space:]]*[[:space:]]+)?)*reset[[:space:]]+(.*[[:space:]])?--h(a(r(d)?)?)?([[:space:];&|)"'"'"']|$)'
# Any stage after the download may be the shell (`curl ... | tee f | bash`), and the shell may be named by path.
re_curl_sh='(curl|wget)[^;|]*(\|[&]?[^;|]+)*\|[&]?[[:space:]]*(([^[:space:]|;&]*/)?(sudo|env)([[:space:]]+-[^[:space:]]+([[:space:]]+[^-[:space:]][^[:space:]]*)?)*[[:space:]]+)?([^[:space:]|;&]*/)?(ba|z|da|k|fi)?sh([[:space:]]|$|[;&)])'
# A download piped into an interpreter that reads its program from standard input (`curl ... | python3`,
# `... | python3 -`). With a program of its own (`| python3 -m json.tool`) the download is data and stays allowed.
re_curl_interp='(curl|wget)[^;|]*(\|[&]?[^;|]+)*\|[&]?[[:space:]]*(([^[:space:]|;&]*/)?(sudo|env)([[:space:]]+-[^[:space:]]+([[:space:]]+[^-[:space:]][^[:space:]]*)?)*[[:space:]]+)?([^[:space:]|;&]*/)?(python[0-9.]*|perl|ruby|node|php|pwsh|powershell)([[:blank:]]+-)?[[:blank:]]*($|[;&|)'$'\n\r'']|[0-9]*>)'
# The same download run through a substitution: `bash <(curl ...)`, `sh -c "$(curl ...)"`, `eval "$(wget ...)"`.
re_sh_subst='(^|[[:space:];&|(])((ba|z|da|k)?sh|source|eval|\.)[[:space:]]+(-[a-zA-Z]+[[:space:]]+)*["'"'"']?(<\(|\$\()[[:space:]]*(curl|wget)[[:space:]]'
re_disk='(^|[;&|])[[:space:]]*(sudo[[:space:]]+)?(shred[[:space:]]|mkfs[.a-z0-9]*|dd[[:space:]]+[^;&|]*of=/dev/(sd|hd|vd|xvd|nvme|mmcblk|loop|md|dm-|mapper|sr))'
# git push --force / -f (--force-with-lease is allowed)
if [[ $cmd =~ $re_push_force ]]; then deny "git force push"; fi
# git reset --hard discards uncommitted work (also with global options such as -C dir)
if [[ $cmd =~ $re_reset_hard ]]; then deny "git reset --hard"; fi
# piping a download straight into a shell
if [[ $cmd =~ $re_curl_sh ]]; then deny "download piped into a shell"; fi
if [[ $cmd =~ $re_curl_interp ]]; then deny "download piped into an interpreter"; fi
if [[ $cmd =~ $re_sh_subst ]]; then deny "download run by a shell through a substitution"; fi
if [[ $cmd =~ $re_disk ]]; then deny "raw disk write or filesystem creation"; fi

# PowerShell/cmd-style commands. Segment-scoped lexical guard like the rm rules above; it does not parse
# PowerShell, so quoting tricks, variables and aliases can evade it. Host permissions remain the real boundary.
ps_open='${'; ps_new='$'   # variables, not inline quotes: quote handling inside ${//} differs on bash 3.2/4.x
ps_src=${cmd//"$ps_open"/"$ps_new"}
shopt -s nocasematch   # bash 3.2 has no ${var,,}; nocasematch makes the patterns below case-insensitive
# The PowerShell form of "download piped into a shell": `irm <url> | iex`, `iex (iwr <url>)`,
# `Invoke-Expression (New-Object Net.WebClient).DownloadString(...)`. Saving a download (`iwr <url> -OutFile f`) is allowed.
re_ps_iex_pipe='(^|[^a-z0-9_-])(iwr|irm|invoke-webrequest|invoke-restmethod|downloadstring|downloaddata|net\.webclient|curl|wget)[^;]*[|][[:space:]]*(iex|invoke-expression)([[:space:];)}]|$)'
re_ps_iex_arg='(^|[[:space:];|&({])(iex|invoke-expression)[[:space:]]*[^;|]*[^a-z0-9_-](iwr|irm|invoke-webrequest|invoke-restmethod|downloadstring|downloaddata|net\.webclient)'
if [[ $cmd =~ $re_ps_iex_pipe ]] || [[ $cmd =~ $re_ps_iex_arg ]]; then
  shopt -u nocasematch; deny "download run by Invoke-Expression"
fi
re_drive='^[a-z]:[\\/]?$'
prev_broad=0   # the previous segment named a broad target: `Get-ChildItem C:\Users -Recurse | Remove-Item -Recurse`
while IFS= read -r seg || [ -n "$seg" ]; do
  read -ra pw <<<"$seg"
  [ "${#pw[@]}" -gt 0 ] || continue
  seg_prev_broad=$prev_broad   # sticky for the rest of the command: a filter stage may sit between listing and delete
  w=${pw[0]//\"/}; w=${w//\'/}
  case "$w" in
    cd|chdir|sl|set-location|pushd|popd) ;;   # a directory change names a place, not something to delete
    *)
      for w in "${pw[@]:1}"; do
        w=${w//\"/}; w=${w//\'/}
        [[ "$w" == -* ]] && continue
        if protected_rm_target "$w"; then prev_broad=1; fi
      done ;;
  esac
  # Command word after the wrappers that run another command line: `cmd /c rd ...`, `powershell -Command Remove-Item ...`.
  k=0
  while [ "$k" -lt "${#pw[@]}" ]; do
    w=${pw[$k]//\"/}; w=${w//\'/}
    case "$w" in
      cmd|cmd.exe)
        k=$((k + 1))
        while [[ "${pw[$k]:-}" == /[a-z] || "${pw[$k]:-}" == /[a-z]:* ]]; do k=$((k + 1)); done ;;
      powershell|powershell.exe|pwsh|pwsh.exe)
        k=$((k + 1))
        while [[ "${pw[$k]:-}" == -* ]]; do
          case "${pw[$k]}" in
            -command|-c|-commandwithargs|-cwa) k=$((k + 1)); break ;;
            -executionpolicy|-ex|-ep|-windowstyle|-w|-inputformat|-outputformat|-configurationname|-settingsfile|-workingdirectory|-wd|-version|-psconsolefile) k=$((k + 2)) ;;
            *) k=$((k + 1)) ;;
          esac
        done ;;
      start|call|sudo) k=$((k + 1)) ;;
      *) break ;;
    esac
  done
  w=${pw[$k]:-}; w=${w//\"/}; w=${w//\'/}
  case "$w" in
    # The PowerShell/cmd form of "filesystem creation": these erase a volume or a disk.
    format-volume|clear-disk|initialize-disk|remove-partition|reset-physicaldisk|diskpart|diskpart.exe)
      shopt -u nocasematch; deny "raw disk write or filesystem creation" ;;
    format|format.com)
      w=${pw[$((k + 1))]:-}; w=${w//\"/}; w=${w//\'/}
      if [[ "$w" =~ $re_drive ]]; then shopt -u nocasematch; deny "raw disk write or filesystem creation"; fi
      continue ;;
    # Recursive deletes (Remove-Item, ri, del, erase, rd, rmdir) on a broad target.
    remove-item|ri|del|erase|rd|rmdir) ;;
    *) continue ;;
  esac
  ps_recursive=0 ps_broad=0 ps_paths=0
  for w in "${pw[@]:$((k + 1))}"; do
    w=${w//\"/}; w=${w//\'/}
    case "$w" in
      -r|-re|-rec|-recu|-recur|-recurs|-recurse|-recurse:*|/s) ps_recursive=1; continue ;;
      -*|/[a-z]) continue ;;
      '$env:userprofile'*|'$env:homepath'*|'$env:homedrive'*|'$env:systemroot'*|'$env:windir'*|'$env:programfiles'*|'$env:programdata'*) ps_broad=1; continue ;;
    esac
    ps_paths=$((ps_paths + 1))
    if protected_rm_target "$w"; then ps_broad=1; fi
  done
  # No path of its own: the delete takes its targets from the pipeline, so the segment before it decides.
  if [ "$ps_paths" -eq 0 ] && [ "$seg_prev_broad" -eq 1 ]; then ps_broad=1; fi
  if [ "$ps_recursive" -eq 1 ] && [ "$ps_broad" -eq 1 ]; then shopt -u nocasematch; deny "recursive delete on a broad target"; fi
done < <(printf '%s' "$ps_src" | tr ';&|(){}' '\n')
shopt -u nocasematch

exit 0
