// What app users read when the project tools fail, worded as
// docs/design-system.md#what-the-screens-say says.
import { PodUnavailable } from '../../src/workspace/pod-io.ts';

/** An installed-app failure with an action the person can actually take. */
class ProjectToolsUnavailable extends PodUnavailable {}

export function desktopProjectError(error: unknown): PodUnavailable {
  if (error instanceof ProjectToolsUnavailable) return error;
  const detail = error instanceof Error ? error.message : String(error);
  console.warn('[den-kit] Project tools failed to start.');
  if (
    /device already opened|disk.*open.*another|another den-kit tab|work is open in another window/i.test(
      detail,
    )
  ) {
    return new ProjectToolsUnavailable(
      'Project tools are already in use.',
      'Close any other den-kit windows, then reopen the app.',
    );
  }
  if (/npm install failed/i.test(detail)) {
    return new ProjectToolsUnavailable(
      'Project dependencies could not be installed.',
      'Check your internet connection and try again. If the problem continues, ask the AI to check the project dependencies, or inspect the terminal output.',
    );
  }
  if (/project build|project preview/i.test(detail)) {
    return new ProjectToolsUnavailable(
      'The project preview could not start.',
      'Ask the AI to check the project, or inspect the terminal output.',
    );
  }
  if (
    /runtime could not be loaded|websocket connection failed|could not connect|unable to connect|failed to fetch|fetch failed|network.*(?:failed|error)|connection.*(?:refused|reset)/i.test(
      detail,
    )
  ) {
    return new ProjectToolsUnavailable(
      'Project tools could not connect.',
      'Check your internet connection and reopen den-kit. If the problem continues, contact the app maintainer.',
    );
  }
  if (/not started after|\btimeout\b|timed? out|too long/i.test(detail)) {
    return new ProjectToolsUnavailable(
      'Project tools are taking longer than expected.',
      'Check your internet connection and try again in a minute. If they still cannot start, reopen the app.',
    );
  }
  if (
    /cross-origin|isolation headers|browser is too old|resizable WebAssembly|Atomics\.waitAsync/i.test(
      detail,
    )
  ) {
    return new ProjectToolsUnavailable(
      'Project tools could not start in this app version.',
      'Update den-kit and try again. If the problem continues, contact the app maintainer.',
    );
  }
  return new ProjectToolsUnavailable(
    'Project tools could not start.',
    'Check your internet connection and reopen den-kit. If the problem continues, contact the app maintainer.',
  );
}
