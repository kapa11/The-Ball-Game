// The floor's surface alone; lines, players and ball come after.
//   bd, bl: direction and distance to the ball      gl: how much light the lines throw here
vec3 glass(vec2 p, vec2 bd, float bl, float gl) {
  vec2 size = vec2(75, 85), q = p + vec2(0, 0), id = floor(q / size), f = (fract(q / size) - .5) * size;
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

