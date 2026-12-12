import { describeError } from "../../shared/formatting/errors";

export function LoanEditorError({ error }: { error: unknown }) {
  return error ? <div className="inline-error" role="alert">{describeError(error)}</div> : null;
}
