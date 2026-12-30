function toKebabCase(value: string): string {
  return value
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export function formatIssueBranchName(
  issueKey: string,
  title: string,
  prefix = "feat",
): string {
  const key = toKebabCase(issueKey);
  const slug = toKebabCase(title).slice(0, 48).replace(/-+$/g, "");
  return `${prefix}/${key}${slug ? `-${slug}` : ""}`;
}

export function formatCheckoutCommand(branchName: string): string {
  return `git switch -c ${branchName}`;
}
