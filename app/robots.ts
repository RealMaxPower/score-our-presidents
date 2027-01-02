import type { MetadataRoute } from "next";
import { SITE_URL } from "@/lib/site-config";

export default function robots(): MetadataRoute.Robots {
  return {
    rules: {
      userAgent: "*",
      // /api/og/ stays open: those are the images social cards load.
      allow: ["/", "/api/og/"],
      // JSON endpoints and signed-in pages have nothing to index, and every
      // crawler request to them is rendered on demand.
      disallow: ["/api/", "/me/", "/admin/"],
    },
    sitemap: `${SITE_URL}/sitemap.xml`,
    host: SITE_URL,
  };
}
