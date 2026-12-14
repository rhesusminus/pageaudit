// main(): routes "diff" to runDiff(), runs the wizard with no arguments in a terminal, then run().
import { run } from './cli.js'
import { runDiff } from './diff-cli.js'
import { askArgs, wantsWizard } from './wizard.js'

// Runs pageaudit for the command line arguments and returns the exit code. With "diff" as the first argument it
// compares two saved JSON reports. With none in a terminal the wizard asks for the setup and runs it only when told
// to. The streams, the environment, the wizard, the audit and diff are given in tests.
export async function main(
  argv,
  { stdin = process.stdin, stdout = process.stdout, env = process.env, ask = askArgs, audit = run, diff = runDiff } = {}
) {
  if (argv[0] === 'diff') return diff(argv.slice(1))
  if (!wantsWizard(argv, stdin, stdout, env)) return audit(argv)
  const setup = await ask()
  // 130 is the usual exit code for a run the user interrupted.
  if (!setup) return 130
  return setup.runNow ? audit(setup.args) : 0
}
