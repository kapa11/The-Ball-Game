// ---- The stands. Rows follow a rounded bowl; a seat is found by how far round (t) and how far back (row) it is.
// The names in capitals that aren't here come from crowdSettings.ts.
uniform vec2 uMood;           // how excited the crowd is, and how far the end-of-match party has got. Both 0 to 1.
const vec2 BOWL = vec2(465, 238); const float BR0 = 140., QL = 922.9115, SP = 12.99875;   // corner centre, corner radius, quarter of the way round, seat spacing
// Two sides, orange and cyan. About one fan in six wears something else from the Tron palette, kept close in brightness.
vec3 seatColour(float who, vec2 seat, float joy) {
  float a = hash(seat + 3.7), b = hash(seat + 51.3);
  vec3 c = mix(vec3(1., .42, .09), vec3(.10, .66, .84), who);
  vec3 other = b < .36 ? vec3(.60, .72, .78) : b < .64 ? vec3(.82, .62, .16) : b < .86 ? vec3(.16, .38, .86) : vec3(.86, .28, .12);   // white, amber, blue, deep orange
  c = mix(c, other, step(a, .17) * .78 * (1. - .7 * joy));
  return c * (.84 + .32 * hash(seat + 19.1));                                  // nobody is exactly as bright as their neighbour
}
// The third tier's light, by how deep into it a seat is. It also ends softly where the window cuts it off.
float thirdLight(float deep, vec2 p) {
  vec2 room = uMid / uZoom - abs(p);
  return (1. - smoothstep(THIRD_LIT, THIRD_LIT + THIRD_FADE, deep)) * smoothstep(0., WINDOW_FADE, min(room.x, room.y));
}
vec3 stands(vec2 p) {
  vec2 q = abs(p), e = q - BOWL; bool corner = e.x > 0. && e.y > 0.;
  float d = (corner ? length(e) : max(e.x, e.y)) - BR0;
  if (d < -14.) return vec3(0);
  float s = corner ? BOWL.y + BR0 * atan(e.y, e.x) : e.x > e.y ? q.y : BOWL.y + BR0 * 1.5707963 + BOWL.x - q.x;
  float t = p.y > 0. ? (p.x > 0. ? s : 2. * QL - s) : (p.x > 0. ? 4. * QL - s : 2. * QL + s);
  float third = d - 7. - 2. * WALK - SECOND_END;                                                 // how far into the third tier this is
  vec3 c = vec3(.0065, .0082, .0094) * exp(-max(d, 0.) / 520.) * (third > 0. ? thirdLight(third, p) : 1.);
  // the wall round the pitch, with one thin line of light on top
  c += vec3(.012, .016, .018) * smoothstep(-9., -7., d) * smoothstep(1., -1., d);
  c = mix(c, mix(uGlow, uEdge, .5) * .30, smoothstep(1.1 + unit * .6, .3, abs(d + 8.)));
  c += uGlow * .020 * exp(-abs(d + 8.) / 9.);
  float back = d - 7., tier = step(FIRST_END, back); back -= tier * WALK;
  if (back < 0. || (tier > .5 && back < FIRST_END)) return c;
  float upper = step(SECOND_END, back); back -= upper * WALK; if (upper > .5 && back < SECOND_END) return c;   // walkways between the three tiers
  float col = floor(t / SP), qi = floor(s / SP), aisle = step(abs(qi - 18.) * abs(qi - 35.) * abs(qi - 53.), .1);
  float row = floor(back / ROW), v = back - (row + .5) * ROW;
  float k = corner ? (BR0 + 7. + (tier + upper) * WALK + (row + .5) * ROW) / BR0 : 1., many = max(1., floor(k + .45));   // far corner rows are longer, so they get more seats
  float u = (fract(t / SP * many) - .5) * SP * k / many, aa = unit * .7;
  int r = int(row); if (r >= ROWS) return c;
  float deep = (row + .5) * ROW - SECOND_END, dim = upper > .5 ? thirdLight(deep, p) : 1.;
  float move = upper > .5 ? THIRD_MOVE * (1. - smoothstep(0., THIRD_STILL, deep)) : 1.;          // the third tier is calmer, and quite still before its light is gone
  vec4 cell = texelFetch(uCrowd, ivec2(int(col) % SEATS, r), 0);               // life, side, rise, joy
  float life = cell.x, fade = exp(-max(d - 80., 0.) / 430.) * (1. - .08 * tier) * dim;
  vec2 seatId = vec2(floor(t / SP * many) + 400. * many, row); vec3 who = seatColour(cell.y, seatId, cell.w);
  float own = hash(seatId), pace = (1.1 + 1.7 * hash(seatId + 8.8)) * SWAY_PACE, busy = .35 + .65 * max(cell.z, cell.w);
  vec2 sway = vec2(sin(uTime * pace + own * 6.28), cos(uTime * pace * .8 + own * 17.)) * SWAY * (1. + MOOD_SWAY * uMood.x) * busy * move;             // everyone shifts about in their own time
  life *= 1. - .10 * move * (.5 - .5 * sin(uTime * pace * 1.3 + own * 40.)) * 2.;
  float spark = max(0., sin(uTime * .55 + own * 91.) - LIGHT_REST) / (1. - LIGHT_REST) * clamp((hash(seatId + 77.) - 1. + LIGHTS + MOOD_LIGHTS * uMood.x + WIN_LIGHTS * uMood.y) * 20., 0., 1.) * (1. - tier * .3) * move;   // now and then someone holds up a light, slowly
  if (aisle > .5) return c + vec3(.016, .020, .022) * fade * step(.5, fract(back / 6.5));   // steps between the blocks
  // Territory: square pixels that change sides.
  float h = 4.6, l = max(abs(u - sway.x * .7), abs(v + LEAN * mix(1., WIN_JUMP, max(uMood.y, MOOD_JUMP * uMood.x)) * cell.z - sway.y * .7));
  float seat = smoothstep(h + aa, h - aa, l);
  c += (vec3(.012, .014, .016) + who * (.095 + .33 * life) + vec3(.7, .85, .9) * spark * .25) * seat * fade;
  return c;
}
