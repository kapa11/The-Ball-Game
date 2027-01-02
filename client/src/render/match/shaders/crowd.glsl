// ---- The stands. Rows follow a rounded bowl; a seat is found by how far round (t) and how far back (row) it is.
// The names in capitals that aren't here come from crowdSettings.ts.
uniform vec2 uMood;           // how excited the crowd is, and how far the end-of-match party has got. Both 0 to 1.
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
#ifdef ELLIPTICAL_FIELD
// Futuristic enclosed elliptical amphitheatre (Galaxy11 visual identity):
// continuous oval 3-tier bowl, 2 concourse LED ribbons, 16 radial access aisles,
// titanium structural ribs, outer canopy enclosure, and 8 perimeter lighting nodes.
vec3 stands(vec2 p) {
  // Fast early exit for interior apron pixels well inside the inner stadium bowl.
  if (dot(p / uEllBowlRadii, p / uEllBowlRadii) < .86) return vec3(0);

  vec3 ec = ellipseClosestQ(abs(p), uEllBowlRadii);
  float d = ec.x;
  if (d < -14.) return vec3(0);

  vec2 cs = ec.yz;
  vec2 csSigned = vec2(p.x < 0. ? -cs.x : cs.x, p.y < 0. ? -cs.y : cs.y);
  float phi = atan(csSigned.y, csSigned.x);
  if (phi < 0.) phi += 2. * PI;

  // Uniform arc-length coordinate `t` via Stage 5D precomputed 2-term Fourier series (CPU/GPU parity).
  float P = uEllBowlArc.x;
  float t = (P / (2. * PI)) * (phi + uEllBowlArc.y * sin(2. * phi) + uEllBowlArc.z * sin(4. * phi));
  t = mod(t, P);

  // Local bowl curvature kappa(phi) for distortion-free outer rows and architectural ribs.
  float speed = length(vec2(uEllBowlRadii.x * cs.y, uEllBowlRadii.y * cs.x));
  float kappa = (uEllBowlRadii.x * uEllBowlRadii.y) / max(speed * speed * speed, 1e-6);
  float dOuter = sdEllipseFast(p, uEllOuterRimRadii);

  // Cool titanium / slate stadium bowl substrate.
  float t0In = uEllTiers.x, t0Out = uEllTiers.y;
  float t1In = uEllTiers.z, t1Out = uEllTiers.w;
  float t2In = uEllTierUpper.x, t2Out = uEllTierUpper.y;
  float third = d - t2In;
  float outerFade = 1. - smoothstep(10., 34., dOuter);
  vec3 titanium = vec3(.011, .015, .021);
  vec3 c = titanium * exp(-max(d, 0.) / 560.) * (third > 0. ? thirdLight(third, p) : 1.) * outerFade;

  // Inner bowl titanium fascia parapet wall + primary curved electric-cyan LED ribbon.
  float pulse = .86 + .14 * sin(t * .035 - uTime * 2.1);
  vec3 ledColor = mix(uEllRimGlow, team(uWave.w), clamp(uWave.z * .85, 0., 1.));
  c += vec3(.024, .032, .042) * smoothstep(-10., -7., d) * smoothstep(2., -1., d);
  c = mix(c, mix(ledColor, uEdge, .35) * (.44 * pulse), smoothstep(1.3 + unit * .6, .3, abs(d + 5.5)));
  c += ledColor * (.032 * pulse) * exp(-abs(d + 5.5) / 11.);

  // Secondary curved LED fascia strips along both concourse decks.
  float concourse1 = smoothstep(1.2 + unit * .5, .2, abs(d - (t0Out + 2.)));
  float concourse2 = smoothstep(1.2 + unit * .5, .2, abs(d - (t1Out + 2.)));
  c += mix(uEllRimGlow, uEdge, .45) * (.22 * concourse1 + .18 * concourse2) * outerFade;
  c += uEllRimGlow * .014 * (exp(-abs(d - (t0Out + 2.)) / 7.) + exp(-abs(d - (t1Out + 2.)) / 8.)) * outerFade;

  // Radial aisle and perimeter lighting coordinates (O(1), zero loops).
  float aisleCount = max(uEllArchitecture.x, 1.);
  float aisleWidth = uEllArchitecture.y;
  float sectorArc = P / aisleCount;
  float aislePhase = fract(t / sectorArc) - .5;
  float aisleArcDist = abs(aislePhase) * sectorArc;
  bool inAisle = aisleArcDist < .5 * aisleWidth;

  float lightCount = max(uEllArchitecture.z, 1.);
  float lightSector = P / lightCount;
  float lightArc = abs(fract(t / lightSector) - .5) * lightSector;

  // O(1) three-tier mapping matching Crowd.ts `getTierRowLayouts()`.
  bool inLower = d >= t0In && d < t0Out;
  bool inMiddle = d >= t1In && d < t1Out;
  bool inUpper = d >= t2In && d <= t2Out;
  float span0 = t0Out - t0In;
  float span1 = t1Out - t1In;

  if ((inLower || inMiddle || inUpper) && dOuter < 16.) {
    float tier = inLower ? 0. : 1.;
    float upper = inUpper ? 1. : 0.;
    float back = inLower ? (d - t0In) : inMiddle ? (span0 + d - t1In) : (span0 + span1 + d - t2In);
    float row = floor(back / ROW);
    float v = back - (row + .5) * ROW;
    int r = int(row);
    if (r >= 0 && r < ROWS) {
      float SP = uCrowdGeom.y;
      float col = floor(t / SP);
      int seatIdx = int(mod(col, float(SEATS)));
      float rowD = d - v;
      float k = 1. + max(rowD, 0.) * kappa;
      float many = max(1., floor(k + .45));
      float u = (fract((t / SP) * many) - .5) * SP * k / many;
      float aa = unit * .7;
      float deep = (row + .5) * ROW - SECOND_END;
      float dim = upper > .5 ? thirdLight(deep, p) : 1.;
      float move = upper > .5 ? THIRD_MOVE * (1. - smoothstep(0., THIRD_STILL, deep)) : 1.;
      float fade = exp(-max(d - 85., 0.) / 460.) * (1. - .07 * tier) * dim * (1. - smoothstep(-10., 12., dOuter));

      if (inAisle) {
        // Illuminated titanium stair treads with crisp cyan-silver handrail accents.
        float stepPattern = step(.5, fract(back / 6.5));
        float rail = smoothstep(1.4 + unit * .5, .2, abs(aisleArcDist - .46 * aisleWidth));
        c += (vec3(.024, .031, .040) * (.55 + .45 * stepPattern) + mix(uEllRimGlow, uEdge, .5) * .09 * rail) * fade;
      } else {
        vec4 cell = texelFetch(uCrowd, ivec2(seatIdx, r), 0);
        float life = cell.x;
        vec2 seatId = vec2(floor((t / SP) * many) + 400. * many, row);
        vec3 who = seatColour(cell.y, seatId, cell.w);
        float own = hash(seatId);
        float pace = (1.1 + 1.7 * hash(seatId + 8.8)) * SWAY_PACE;
        float busy = .35 + .65 * max(cell.z, cell.w);
        vec2 sway = vec2(sin(uTime * pace + own * 6.28), cos(uTime * pace * .8 + own * 17.)) * SWAY * (1. + MOOD_SWAY * uMood.x) * busy * move;
        life *= 1. - .10 * move * (.5 - .5 * sin(uTime * pace * 1.3 + own * 40.)) * 2.;
        float spark = max(0., sin(uTime * .55 + own * 91.) - LIGHT_REST) / (1. - LIGHT_REST) * clamp((hash(seatId + 77.) - 1. + LIGHTS + MOOD_LIGHTS * uMood.x + WIN_LIGHTS * uMood.y) * 20., 0., 1.) * (1. - tier * .3) * move;
        float h = 4.6;
        float l = max(abs(u - sway.x * .7), abs(v + LEAN * mix(1., WIN_JUMP, max(uMood.y, MOOD_JUMP * uMood.x)) * cell.z - sway.y * .7));
        float seat = smoothstep(h + aa, h - aa, l);
        c += (vec3(.014, .018, .024) + who * (.095 + .33 * life) + vec3(.78, .92, 1.) * spark * .26) * seat * fade;
      }
    }
  } else if (d >= t0Out && d < t2In && dOuter < 14.) {
    // Concourse walkways between seating tiers: brushed titanium deck + radial expansion joints.
    float deckTone = .018 + .005 * smoothstep(2.5, .5, abs(aisleArcDist));
    c += vec3(deckTone, deckTone * 1.25, deckTone * 1.55) * outerFade;
  }

  // Futuristic silver-titanium structural ribs framing the upper deck and outer stadium canopy.
  float kRib = 1. + max(d, 0.) * kappa;
  float ribFrac = fract(t / sectorArc);
  float ribDist = min(ribFrac, 1. - ribFrac) * sectorArc * kRib;
  float ribLine = smoothstep(2.8 + unit, .7, ribDist);
  float ribZone = smoothstep(t1Out - 10., t2In + 20., d) * (1. - smoothstep(2., 12., dOuter));
  c += mix(vec3(.06, .08, .11), uEdge * .26, smoothstep(-16., 4., dOuter)) * ribLine * ribZone;

  // Outer futuristic enclosed stadium canopy shell (titanium + silver rim + electric-cyan trim).
  float shellMask = smoothstep(-16., -3., dOuter) * (1. - smoothstep(16., 32., dOuter));
  vec3 shellColor = mix(vec3(.024, .032, .044), vec3(.048, .062, .080), smoothstep(-14., 4., dOuter));
  c = mix(c, shellColor + uEdge * .16 * ribLine, shellMask * .86);
  float outerRimEdge = smoothstep(1.8 + unit * .7, .3, abs(dOuter));
  float innerCanopyEdge = smoothstep(1.6 + unit * .7, .3, abs(dOuter + 14.));
  c += uEdge * (.38 * outerRimEdge) + uEllRimGlow * (.30 * innerCanopyEdge);
  c += uEllRimGlow * .026 * exp(-abs(dOuter + 14.) / 14.) * (1. - smoothstep(12., 34., dOuter));

  // 8 cool-white perimeter stadium lighting nodes mounted along the canopy + inward beam wash.
  float lightPodRadial = exp(-pow((dOuter + 10.) / 8., 2.));
  float lightPodCore = exp(-pow(lightArc / 12., 2.)) * lightPodRadial;
  float lightBeam = exp(-pow(lightArc / 58., 2.)) * smoothstep(20., -16., dOuter) * smoothstep(-10., 110., d);
  vec3 coolWhite = vec3(.90, .96, 1.);
  c += coolWhite * (.55 * lightPodCore + .045 * lightBeam);

  return c;
}
#else
vec3 stands(vec2 p) {
  vec2 BOWL = uBowl.xy;
  float BR0 = uBowl.z, QL = uCrowdGeom.x, SP = uCrowdGeom.y;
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
  float col = floor(t / SP), qi = floor(s / SP), aisle = step(abs(qi - uCrowdAisles.x) * abs(qi - uCrowdAisles.y) * abs(qi - uCrowdAisles.z), .1);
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
#endif
