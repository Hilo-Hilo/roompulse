// These codepoints are included in the local Material Symbols font subset.
const glyphs = {
  add: "\ue145",
  add_circle: "\ue990",
  arrow_back: "\ue5c4",
  article: "\uef42",
  auto_awesome: "\ue65f",
  call_end: "\uf0bc",
  campaign: "\uef49",
  check_circle: "\uf0be",
  chevron_right: "\ue5cc",
  content_copy: "\ue14d",
  dashboard: "\ue871",
  download: "\uf090",
  favorite: "\ue87e",
  memory: "\ue322",
  menu: "\ue5d2",
  menu_open: "\ue9bd",
  mic: "\ue31d",
  mic_off: "\ue02b",
  movie: "\ue404",
  pause: "\ue034",
  play_arrow: "\ue037",
  refresh: "\ue5d5",
  schedule: "\uefd6",
  settings: "\ue8b8",
  stop_circle: "\uef71"
};

export default function MaterialIcon({
  name,
  filled = false
}: {
  name: keyof typeof glyphs;
  filled?: boolean;
}) {
  return (
    <span
      aria-hidden="true"
      className={filled ? "material-symbols-outlined filled" : "material-symbols-outlined"}
    >
      {glyphs[name]}
    </span>
  );
}
