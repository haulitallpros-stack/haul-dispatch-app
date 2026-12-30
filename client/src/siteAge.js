export const DEFAULT_SITE_AGE_GREEN_MAX = 14;
export const DEFAULT_SITE_AGE_YELLOW_MAX = 30;
export const SITE_AGE_MAX_DAYS = 3650;

export const SITE_AGE_COLORS = {
  green: "#2f9e44",
  yellow: "#e0a800",
  red: "#b61b00",
};

export function normalizeSiteAgeLimits(input = {}) {
  const greenMax = Number.isInteger(input.greenMax) ? input.greenMax : DEFAULT_SITE_AGE_GREEN_MAX;
  const yellowMax = Number.isInteger(input.yellowMax) ? input.yellowMax : DEFAULT_SITE_AGE_YELLOW_MAX;
  if (greenMax < 0 || yellowMax <= greenMax || greenMax > SITE_AGE_MAX_DAYS || yellowMax > SITE_AGE_MAX_DAYS) {
    return { greenMax: DEFAULT_SITE_AGE_GREEN_MAX, yellowMax: DEFAULT_SITE_AGE_YELLOW_MAX };
  }
  return { greenMax, yellowMax };
}

export function siteAgeLimitsFromSettings(settings) {
  return normalizeSiteAgeLimits({
    greenMax: settings?.siteAgeGreenMax,
    yellowMax: settings?.siteAgeYellowMax,
  });
}

export function isAgedCan(can) {
  return !!can && can.status === "on_site" && !can.retired;
}

export function siteAgeDays(can) {
  const n = Number(can?.daysOnSite);
  return Number.isFinite(n) ? Math.max(0, Math.floor(n)) : 0;
}

export function siteAgeGroup(can, limits) {
  if (!isAgedCan(can)) return null;
  const days = siteAgeDays(can);
  const { greenMax, yellowMax } = normalizeSiteAgeLimits(limits);
  if (days <= greenMax) return "green";
  if (days <= yellowMax) return "yellow";
  return "red";
}

export function siteAgeRangeLabel(group, limits) {
  const { greenMax, yellowMax } = normalizeSiteAgeLimits(limits);
  if (group === "green") return greenMax === 0 ? "0 days" : `0–${greenMax} days`;
  if (group === "yellow") return `${greenMax + 1}–${yellowMax} days`;
  if (group === "red") return `${yellowMax + 1}+ days`;
  return "";
}

export function siteAgeDaysLabel(can) {
  if (!isAgedCan(can)) return "";
  const days = siteAgeDays(can);
  return days === 1 ? "1 day on site" : `${days} days on site`;
}

export function matchesSiteAgeFilter(can, filter, limits) {
  if (!filter || filter === "all") return true;
  return siteAgeGroup(can, limits) === filter;
}

export function siteAgePinColor(can, limits, statusColors) {
  const group = siteAgeGroup(can, limits);
  if (group) return SITE_AGE_COLORS[group];
  return statusColors?.[can?.status] || statusColors?.on_site;
}
