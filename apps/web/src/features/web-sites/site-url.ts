import { type WebSite } from "@linksense/shared"

/** The public slug alias, including an auto-generated UUID slug. */
export function siteCustomAliasUrl(site: WebSite): string | undefined {
  return site.alias_url
}

/** Where a site's visit action should open: the stable application URL. */
export function siteVisitUrl(site: WebSite): string {
  return site.url ?? site.url_path
}
