// Old WordPress URLs (/?page_id=595, /?p=12) -> homepage, permanently, without the query.
// vercel.json redirects them to /old-page first because a plain redirect to "/" would
// carry the query along and loop.
export default function handler(req, res) {
  res.setHeader("Cache-Control", "public, max-age=0, s-maxage=86400");
  res.setHeader("Location", "https://www.aspagil.com/");
  res.status(301).end();
}
