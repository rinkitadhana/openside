import changelog from "../../../../CHANGELOG.md?raw";

export const releasesUrl = "https://github.com/rinkitadhana/openside/releases";

// The release workflow prepends stable releases, newest first.
const dateFormat = new Intl.DateTimeFormat("en-US", {
  dateStyle: "medium",
  timeZone: "UTC",
});

export const releases = changelog
  .split(/^## /m)
  .flatMap((entry) => {
    const header = entry.match(
      /^\[(v\d+\.\d+\.\d+)\]\([^)]+\) [—-] (\d{4}-\d{2}-\d{2})/,
    );
    if (!header) return [];
    const [, version, date] = header;
    const [first, next] = entry
      .slice(header[0].length)
      .trim()
      .split(/\r?\n\s*\r?\n/);
    const heading = first.startsWith("### ");
    const title = heading ? first.slice(4) : "Openside " + version;
    const summary = ((heading ? next : first) ?? "")
      .split(/\r?\n/)[0]
      .replace(/^- (?:\w+(?:\([^)]+\))?: )?/, "")
      .replace(/\s*\(#\d+\)$/, "")
      .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
      .replace(/\*\*|`/g, "");
    return [
      {
        version,
        date,
        label: dateFormat.format(new Date(date)),
        title,
        summary,
      },
    ];
  })
  .slice(0, 3);
