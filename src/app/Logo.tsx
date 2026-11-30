/** Gimme5 logo: "gimme" + a blue disc with a yellow open hand showing five (the 5 cards of a lineup). */
export function Logo({ height = 40, onDark = true }: { height?: number; onDark?: boolean }) {
  // eslint-disable-next-line @next/next/no-img-element
  return <img className="logo" src={onDark ? "/logo-on-dark.svg" : "/logo-on-light.svg"} alt="Gimme5" height={height} style={{ height, width: "auto" }} />;
}
