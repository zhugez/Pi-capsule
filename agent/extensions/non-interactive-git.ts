// Pi's shells have no terminal, so a git editor (commit without -m, rebase -i, tag -a)
// waits for input forever. ":" makes git keep its default text or abort on an empty message.
// Set on process.env because Pi builds every child environment from it.
export default function () {
  process.env.GIT_EDITOR = ":";
  process.env.GIT_SEQUENCE_EDITOR = ":";
}
