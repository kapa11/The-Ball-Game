// The floor's surface alone; lines, players and ball come after.
//   bd, bl: direction and distance to the ball      gl: how much light the lines throw here
#ifdef ELLIPTICAL_FIELD
vec3 glass(vec2 p, vec2 bd, float bl, float gl) {
  // Galaxy11-inspired deep emerald futuristic turf with crisp mowing bands, subtle
  // elliptical contour sheen, cool-white overhead stadium illumination, and live reflections.
  float stripeW = max(uEllTierUpper.z, 1.);
  float band = smoothstep(-.18, .18, sin((p.x / stripeW) * PI));
  float ellNorm = length(p / uPitchHalf);
  float ovalBand = .5 + .5 * cos(ellNorm * 18.);

  vec3 turfDark = vec3(.018, .064, .049);
  vec3 turfLight = vec3(.026, .086, .066);
  vec3 c = mix(turfDark, turfLight, band);
  c *= .95 + .07 * ovalBand;
  c *= .94 + .12 * noise(p * .55);

  // Overhead cool-white arena lighting pool + subtle 8-node perimeter directional wash.
  float phi = atan(p.y / uPitchHalf.y, p.x / uPitchHalf.x);
  float lightPools = .5 + .5 * cos(uEllArchitecture.z * (phi - PI / uEllArchitecture.z));
  float centerPool = exp(-ellNorm * ellNorm * .65);
  vec3 stadiumLight = vec3(.90, .96, 1.) * (.018 * centerPool + .009 * lightPools * smoothstep(.35, 1., ellNorm));
  c += stadiumLight;

  // Fine high-tech arena turf micro-weave that picks up line glow, ball, and player illumination.
  const float G = 8.0;
  vec2 d = (fract(p / G) - .5) * G;
  float weave = smoothstep(1.25 + unit, 1.25 - unit, length(d)) * smoothstep(3.2, 1.2, unit);
  float near = exp(-bl * bl / 4200.);
  vec3 k = vec3(.010, .022, .020) + uGlow * gl * .85 + COOL * near * .14;
  for (int i = 0; i < 6; i++) {
    float m = length(p - uMen[i].xy);
    k += team(uMen[i].z) * .28 * exp(-m * m / 1500.);
  }
  c += k * weave;
  // Soft perimeter depth vignette right inside the elliptical touchline.
  c *= 1. - .16 * smoothstep(.86, 1., ellNorm);
  return c;
}
#else
vec3 glass(vec2 p, vec2 bd, float bl, float gl) {
  vec2 size = uFloorTile, q = p + vec2(0, 0), id = floor(q / size), f = (fract(q / size) - .5) * size;
  float tone = hash(id + 7.), e = min(size.x * .5 - abs(f.x), size.y * .5 - abs(f.y));
  vec3 c = vec3(.030, .038, .042) * (.82 + .36 * tone) + vec3(.010, .013, .015) * dot(f / size, vec2(-.6, .9));   // each slab catches the room a little differently
  c *= .94 + .12 * noise(p * .8);
  // Grip dots, printed on the glass. They pick up light from the lines, the ball and the players under them.
  const float G = 7.5; vec2 d = (fract(p / G) - .5) * G; float dot_ = smoothstep(1.35 + unit, 1.35 - unit, length(d)) * smoothstep(3.2, 1.2, unit);
  float near = exp(-bl * bl / 4200.);
  vec3 k = vec3(.018, .024, .027) + uGlow * gl * 1.1 + COOL * near * .13;
  for (int i = 0; i < 6; i++) { float m = length(p - uMen[i].xy); k += team(uMen[i].z) * .30 * exp(-m * m / 1500.); }
  c += k * dot_;
  c *= 1. - .75 * smoothstep(1.1 + unit * .5, .3, e); c += vec3(.030, .038, .042) * smoothstep(1. + unit, 0., abs(e - 2.2)) * .55;
  return c;
}
#endif
