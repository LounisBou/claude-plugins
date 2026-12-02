# The setup of a zsh in a /terminal pane: hooks/terminal.ts starts the pane with ZDOTDIR on this
# folder. The operator's ZDOTDIR is given back first and their own files are read as without it.
if [[ -n ${ORCH_TERMINAL_ZDOTDIR-} ]]; then
  export ZDOTDIR=$ORCH_TERMINAL_ZDOTDIR
  unset ORCH_TERMINAL_ZDOTDIR
else
  unset ZDOTDIR
fi
[[ -r ${ZDOTDIR:-$HOME}/.zshenv ]] && . ${ZDOTDIR:-$HOME}/.zshenv

# zsh-autocomplete, loaded by a ~/.zshrc, makes the up arrow open a history list. At the first
# prompt, every startup file read, the arrows recall one command at a time again. Where it is not
# loaded, its widget is absent and no key is touched.
if [[ -o interactive ]]; then
  __orchestrator_terminal_arrows() {
    precmd_functions=(${precmd_functions:#__orchestrator_terminal_arrows})
    (( ${+widgets[down-line-or-select]} )) || return 0
    autoload -Uz up-line-or-beginning-search down-line-or-beginning-search
    zle -N up-line-or-beginning-search
    zle -N down-line-or-beginning-search
    bindkey '^[[A' up-line-or-beginning-search
    bindkey '^[OA' up-line-or-beginning-search
    bindkey '^[[B' down-line-or-beginning-search
    bindkey '^[OB' down-line-or-beginning-search
  }
  precmd_functions+=(__orchestrator_terminal_arrows)
fi
