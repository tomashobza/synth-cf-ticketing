import * as v from "valibot";

export interface FieldError {
  path: string;
  message: string;
}

export function formatIssues(issues: readonly v.BaseIssue<unknown>[]): FieldError[] {
  return issues.map((issue) => ({
    path: v.getDotPath(issue) ?? "",
    message: issue.message,
  }));
}
