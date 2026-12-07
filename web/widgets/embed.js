// « Page web »: shows a web page chosen by the user (agenda, ENT page, video,
// radio…) on the home screen, in a sandboxed frame.
//
// Privacy/security: only https pages, never repronote's own origin (a page of
// ours with scripts in the frame could call the API). The sandbox has no
// allow-top-navigation, so the page can't navigate the app away; it runs in
// its own origin and can't read ours. Nothing is loaded until the user types
// an address: like any page they open, that site sees their IP address.
import { h, emptyState, keepAlive } from "../lib.js";

/** Height of the frame: fixed pixels, or the 16:9 shape of a video. */
const HEIGHTS = {
  video: null,
  small: 220,
  normal: 360,
  large: 560,
  xl: 800,
};

const frames = new Map(); // widget id -> { src, frame }: the same frame across re-renders

/** YouTube page links don't work in a frame: use the embed address (no-cookie domain). */
function youtubeEmbed(url) {
  const host = url.hostname.replace(/^www\.|^m\./, "");
  let id = null;
  if (host === "youtu.be") id = url.pathname.slice(1);
  else if (host === "youtube.com" && url.pathname === "/watch") id = url.searchParams.get("v");
  else if (host === "youtube.com" && url.pathname.startsWith("/shorts/")) id = url.pathname.split("/")[2];
  if (!id || !/^[\w-]{6,20}$/.test(id)) return null;
  return `https://www.youtube-nocookie.com/embed/${id}`;
}

/** The address to load, or { error } in words for the student. */
export function embedSource(input) {
  const text = String(input ?? "").trim();
  if (!text) return { error: null };
  let url;
  try {
    url = new URL(/^[a-z][\w+.-]*:/i.test(text) ? text : `https://${text}`);
  } catch {
    return { error: "Cette adresse n'est pas valide." };
  }
  if (url.protocol !== "https:") return { error: "Seules les adresses en https:// peuvent être affichées." };
  if (url.origin === location.origin) return { error: "Impossible d'afficher repronote dans lui-même." };
  return { src: youtubeEmbed(url) ?? url.href, page: url.href, host: url.hostname };
}

function frameFor(id, src) {
  let entry = frames.get(id);
  if (!entry || entry.src !== src) {
    const frame = h("iframe", {
      class: "embed-frame",
      src,
      title: "Page intégrée",
      loading: "lazy",
      // Only "http://localhost:<port>" is sent, no path: YouTube refuses to play
      // with no referrer at all (error 153).
      referrerpolicy: "origin",
      sandbox: "allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-presentation",
      allow: "fullscreen; picture-in-picture; encrypted-media",
      allowfullscreen: true,
    });
    entry = { src, frame };
    frames.set(id, entry);
  }
  return entry.frame;
}

export default {
  type: "embed",
  title: "Page web",
  description: "Affiche une page web de votre choix sur l'accueil (agenda, vidéo YouTube, site de la classe…).",
  needs: [],
  defaults: { title: "", url: "", height: "normal" },
  settings: [
    { key: "url", label: "Adresse (https://…)", type: "text", max: 2000, placeholder: "https://…" },
    { key: "title", label: "Titre", type: "text", placeholder: "Page web" },
    { key: "height", label: "Hauteur", type: "select", options: [
      { value: "video", label: "Vidéo (16:9)" },
      { value: "small", label: "Petite" },
      { value: "normal", label: "Moyenne" },
      { value: "large", label: "Grande" },
      { value: "xl", label: "Très grande" },
    ] },
  ],

  render(_data, settings, ctx) {
    const source = embedSource(settings.url);
    if (!source.src) {
      return [
        emptyState(source.error ?? "Aucune page choisie."),
        h("p", { class: "muted small" }, "Collez son adresse dans les réglages ⚙ de ce widget."),
      ];
    }
    const id = ctx?.id ?? "preview";
    const frame = frameFor(id, source.src);
    // Changing the height must not reload the page: set it on the kept frame.
    const px = HEIGHTS[settings.height] ?? HEIGHTS.normal;
    frame.classList.toggle("video", px === null);
    frame.style.height = px === null ? "" : `${px}px`;
    return [
      keepAlive(`embed:${id}`, frame),
      h("p", { class: "muted small embed-foot" },
        "Page vide ? Certains sites refusent d'être affichés ailleurs. ",
        h("a", { href: source.page, target: "_blank", rel: "noreferrer noopener" }, `Ouvrir ${source.host} ↗`)),
    ];
  },
};
