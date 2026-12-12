// Provider messages can contain request text or credentials. Return only known
// categories and recovery steps, including for errors before model dispatch.
import type { LlmError } from '../../src/host/ai.ts';
import type { Route } from './providers.ts';

export function requestFailure(error: unknown, route: Route, opening = false): LlmError {
  const raw = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
  const detail = raw.slice(0, 4096);
  if (
    code === 'auth' ||
    (code !== 'connection' &&
      /\b401\b|unauthorized|authentication[_ ]error|invalid[_ ]api[_ ]key|token expired|sign.in needs to be renewed|needs authorization|sign in to continue|subscription_sharing_(?:v2_)?invalid_user/i.test(
        detail,
      ))
  )
    return {
      code: 'auth',
      message: 'The connection needs authorization.',
      fix:
        route === 'plan'
          ? 'In Settings, click Choose account and sign in again. Then resend your request.'
          : 'In Settings, remove the connection and turn it on again with a valid key. Then resend your request.',
    };
  if (/subscription_sharing_workplace_individual_usage_limit_exceeded/i.test(detail))
    return {
      code: 'quota',
      message: 'Your workspace usage limit was reached.',
      fix: 'Ask your workspace administrator to raise the limit, then try again.',
    };
  if (
    /usage_limit_exceeded|insufficient_quota|quota exceeded|billing|credit balance|usage limit reached/i.test(
      detail,
    )
  )
    return {
      code: 'quota',
      message: 'The usage limit was reached.',
      fix:
        route === 'plan'
          ? 'Open Manage usage in Settings and try again when your limit resets.'
          : 'Check the API account’s usage and billing before trying again.',
    };
  if (
    /\b429\b|rate.?limit|too many requests|overloaded|server_busy|\b(?:502|503|529)\b/i.test(detail)
  )
    return {
      code: 'busy',
      message: 'The model is busy or processing too many requests.',
      fix: 'Wait a moment, then send your request again.',
    };
  if (
    /\b413\b|(?:image|attachment|payload|request body|file).{0,50}(?:too.large|too.big|exceeds|size limit)|request_too_large|too many images/i.test(
      detail,
    )
  )
    return {
      code: 'attachment',
      message: 'The request is too large.',
      fix: 'Remove some sketches or attachments and send your request again.',
    };
  if (/context_length_exceeded|context window|too many tokens|prompt is too long/i.test(detail))
    return {
      code: 'context',
      message: 'The conversation is too long for this model.',
      fix: 'Choose a model with a larger context in Settings or send a shorter request.',
    };
  if (/\b(?:408|504)\b|timed? out|timeout|ETIMEDOUT|did not answer/i.test(detail))
    return {
      code: 'timeout',
      message: 'The request timed out.',
      fix: 'Check the connection and send your request again.',
    };
  if (
    code === 'connection' ||
    /network|connection|fetch failed|disconnected|ECONN|EPIPE|ENOTFOUND|stream (?:ended|was interrupted)|socket/i.test(
      detail,
    )
  )
    return {
      code: 'connection',
      message: 'The connection to the model was interrupted.',
      fix:
        route === 'ollama'
          ? 'Check that the local model is running, then send your request again.'
          : 'Check your internet connection and send your request again.',
    };
  if (
    /\b403\b|subscription_sharing_(?:unsupported_capability|user_not_eligible|route_not_supported)|permission_denied/i.test(
      detail,
    )
  )
    return {
      code: 'permission',
      message: 'The selected connection does not allow this request.',
      fix: 'Check the account permissions or choose another connection in Settings.',
    };
  return {
    message: opening ? 'Could not open this connection.' : 'The request could not finish.',
    fix: 'Check the connection in Settings and try again.',
  };
}
