import {
  SITE_AGE_COLORS,
  matchesSiteAgeFilter,
  siteAgeDaysLabel,
  siteAgeGroup,
  siteAgeLimitsFromSettings,
  siteAgeRangeLabel,
} from "../siteAge.js";

const GROUPS = ["green", "yellow", "red"];

export function SiteAgeBar({ data, filter = "all", onFilter }) {
  const limits = siteAgeLimitsFromSettings(data?.settings);
  const onSite = (data?.dumpsters || []).filter((c) => c.status === "on_site" && !c.retired);
  const counts = { green: 0, yellow: 0, red: 0 };
  for (const can of onSite) {
    const group = siteAgeGroup(can, limits);
    if (group) counts[group] += 1;
  }
  return (
    <div className="site-age">
      <div className="site-age-legend" aria-label="Days on site colors">
        <span className="site-age-legend-title">Days on site</span>
        {GROUPS.map((group) => (
          <span key={group}>
            <i style={{ background: SITE_AGE_COLORS[group] }} aria-hidden="true" />
            {siteAgeRangeLabel(group, limits)}
          </span>
        ))}
      </div>
      {onFilter ? (
        <div className="filters site-age-filters" role="group" aria-label="Filter by days on site">
          <button className="btn tiny secondary" type="button" aria-pressed={filter === "all"} onClick={() => onFilter("all")}>
            All days ({onSite.length})
          </button>
          {GROUPS.map((group) => (
            <button key={group} className={`btn tiny secondary site-age-filter site-age-${group}`} type="button" aria-pressed={filter === group} onClick={() => onFilter(filter === group ? "all" : group)}>
              <i style={{ background: SITE_AGE_COLORS[group] }} aria-hidden="true" />
              {siteAgeRangeLabel(group, limits)} ({counts[group]})
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

export function SiteAgeChip({ can, settings }) {
  const limits = siteAgeLimitsFromSettings(settings);
  const group = siteAgeGroup(can, limits);
  if (!group) return null;
  return (
    <span className={`chip site-age-chip site-age-${group}`}>
      <i style={{ background: SITE_AGE_COLORS[group] }} aria-hidden="true" />
      {siteAgeDaysLabel(can)}
    </span>
  );
}

export function canPassesSiteAgeFilter(can, filter, settings) {
  return matchesSiteAgeFilter(can, filter, siteAgeLimitsFromSettings(settings));
}
