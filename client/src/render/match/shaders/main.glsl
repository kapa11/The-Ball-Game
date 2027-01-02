// A net of thin cords that bulges where the ball sits in it.
vec3 net(vec2 p) {
  float s = sign(p.x);
#ifdef ELLIPTICAL_FIELD
  float goalAnchorX = uEllGoalLineX;
#else
  float goalAnchorX = uPitchHalf.x;
#endif
  vec2 q = vec2(abs(p.x) - goalAnchorX, p.y);
  if (q.x < 0. || q.x > uGoal.y || abs(q.y) > uGoal.x) return vec3(0);
  vec2 b = p - uBall.xy; float in_ = smoothstep(goalAnchorX + 5., goalAnchorX + 20., abs(uBall.x)); q += b * vec2(s, 1.) * -.35 * in_ * exp(-dot(b, b) / 420.);
  vec2 g = abs(fract(q / 7.) - .5) * 7.; float cord = smoothstep(.55 + unit * .6, .1, 3.5 - max(g.x, g.y)) * smoothstep(3.4, 1.4, unit);
  float hit = uWave.z * step(.5, abs(sign(uWave.x) - s) < .5 ? 1. : 0.);
  vec3 k = mix(team(step(0., p.x)), team(uWave.w), clamp(hit * 2., 0., 1.));
  return (vec3(.10, .12, .13) + k * .16) * cord * (.55 + .45 * q.x / max(uGoal.y, 1.)) + k * (.018 + .10 * hit);
}

const float ICO = .5257, ICP = .8507;
vec3 football(vec3 n) {
  vec3 m = abs(uSpin * n);
  float d = max(max(m.y * ICP + m.x * ICO, m.z * ICP + m.y * ICO), m.x * ICP + m.z * ICO);
  return mix(vec3(1.), vec3(.05, .07, .08), smoothstep(.922, .942, d));
}
uniform float uDusk;
void main() {
  vec2 p = (gl_FragCoord.xy - uMid) / uZoom, uv = p / uTexSpan + .5; unit = 1. / uZoom;
  float inTex = step(abs(p.x), uTexClip.x) * step(abs(p.y), uTexClip.y);
  vec4 a = texture(uA, uv) * inTex; vec3 tr = texture(uTrail, uv).rgb * inTex;
  float near = a.y * a.y, wide = a.z * a.z;
#ifdef ELLIPTICAL_FIELD
  // Exact elliptical playing boundary clipped by the straight chord goal lines.
  vec3 pitchEc = ellipseClosestQ(abs(p), uPitchHalf);
  float wall = max(pitchEc.x, abs(p.x) - uEllGoalLineX);
  float on = smoothstep(unit, -unit, wall);
  float goalAnchorX = uEllGoalLineX;
#else
  vec2 k = abs(p) - (uPitchHalf - uCornerRadius); float wall = length(max(k, 0.)) + min(max(k.x, k.y), 0.) - uCornerRadius;
  float on = smoothstep(unit, -unit, wall);
  float goalAnchorX = uPitchHalf.x;
#endif
  vec2 bd = uBall.xy - p; float bl = length(bd);
  // line colour: boundary, markings, or a team's colour round its goal
  float edge = smoothstep(14., 5., abs(wall));
  float goalHalfDepth = uGoal.y * .5;
  float gw = exp(-length(max(abs(vec2(abs(p.x) - (goalAnchorX + goalHalfDepth), p.y)) - vec2(goalHalfDepth, uGoal.x), 0.)) / 14.);
  vec3 L = mix(uGlow, uEdge, edge); L = mix(L, team(step(0., p.x)), smoothstep(.15, .6, gw) * smoothstep(goalAnchorX - 6., goalAnchorX + 4., abs(p.x)));
  float w = uWave.z * exp(-pow((length(p - vec2(uWave.x, 0)) - uWave.y) / 90., 2.));   // a goal: one slow wave in the scorers' colour
  L = mix(L, team(uWave.w), clamp(w * 1.3, 0., 1.));

#ifdef ELLIPTICAL_FIELD
  vec3 c = on > 0. ? glass(p, bd, bl, near + wide) * on : vec3(0);
  if (on < 1.) {
    // Continuous elliptical titanium apron between pitch boundary and inner bowl wall.
    float dApron = sdEllipseFast(p, uEllApronRadii);
    float dBowlFast = sdEllipseFast(p, uEllBowlRadii);
    float apronMask = smoothstep(6., -8., dApron) * smoothstep(2., -10., dBowlFast);
    float apronAngle = atan(p.y / uEllApronRadii.y, p.x / uEllApronRadii.x);
    float seam = smoothstep(.985, 1., abs(cos(apronAngle * uEllArchitecture.x * .5)));
    vec3 apronCol = vec3(.013, .018, .025) * (.92 + .08 * noise(p * .35)) + vec3(.012, .017, .024) * seam;
    // Soft cyan wash along the outer apron edge where it meets the stadium bowl wall.
    apronCol += uEllRimGlow * .014 * smoothstep(-34., 0., dApron);
    c += (1. - on) * (apronCol * apronMask + stands(p));
  }
  c += net(p);
#else
  vec3 c = glass(p, bd, bl, near + wide);
  c *= on; c += (1. - on) * (vec3(.0090, .0115, .0125) * smoothstep(uApronFade.x, uApronFade.y, abs(p.x)) * smoothstep(uApronFade.z, uApronFade.w, abs(p.y)) + stands(p)); c += net(p);
#endif
  c += L * (near * .62 + wide * 1.1);                              // radiance
  c += COOL * on * .020 * exp(-bl * bl / 5200.);
  c += ((ORANGE * tr.g + BLUE * 1.3 * tr.b) * .045 + COOL * tr.r * tr.r * .085) * on;      // trails, kept faint
  c = mix(c, mix(L, vec3(1), .16) * 1.02, a.x);

#ifdef ELLIPTICAL_FIELD
  c *= 1. - uDusk * smoothstep(24., 0., sdEllipseFast(p, uDuskHalf));
#else
  c *= 1. - uDusk * smoothstep(20., 0., max(abs(p.x) - uDuskHalf.x, abs(p.y) - uDuskHalf.y)); // the match is over
#endif
  float R = uEntityRadii.x;
  float BR = uEntityRadii.y;
  for (int i = 0; i < 6; i++) {                                                          // players
    vec4 m = uMen[i]; vec2 h = p - m.xy; float r = length(h); if (r > 70.) continue;
    vec3 t = team(m.z); float s = smoothstep(R + unit * .7, R - unit * .7, r), out_ = max(r - R, 0.);
    c *= 1. - .6 * exp(-max(length(h - vec2(1.5, -2.5)) - R, 0.) / 4.);
    c += t * (.17 * exp(-out_ / 7.) + .035 * exp(-out_ / 24.)) * (1. - s);
    float ang = atan(h.y, h.x), brushed = pow(.5 + .5 * cos(2. * ang - 1.5), 5.);
    vec3 k = vec3(.016, .019, .021) + vec3(.050, .058, .062) * brushed * smoothstep(8.6, 7.4, r) * smoothstep(1., 4., r);     // machined hub
    k *= 1. - .6 * smoothstep(1.2, .2, abs(r - 8.6)); k += t * .16 * exp(-abs(r - 11.4) / 2.2);
    k += vec3(.10, .11, .12) * smoothstep(1.3, .1, abs(r - 14.4)) * (.4 + .6 * max(dot(h / max(r, 1.), vec2(-.55, .83)), 0.));   // rim catches the light
    k = mix(k, mix(t, vec3(1), .14) * 1.55, smoothstep(unit * .8, -unit * .8, abs(r - 11.4) - 1.9));
    float along = dot(h, uFace[i]), across = abs(dot(h, vec2(-uFace[i].y, uFace[i].x)));                                       // direction mark
    k = mix(k, mix(t, vec3(1), .35) * 1.5, smoothstep(unit * .8, -unit * .8, across - 1.25) * step(2.5, along) * step(along, 10.5));
    if (m.w > .5) k = mix(k, vec3(1.4), smoothstep(unit * .8, -unit * .8, r - 3.6));
    c = mix(c, k, s);
    if (m.w > .5) c = mix(c, vec3(.95), smoothstep(unit, 0., abs(r - 20.5) - .7));
  }
  c *= 1. - .55 * smoothstep(17., 8., length(bd - vec2(-2, 3)));                         // ball
  c += COOL * (.20 * exp(-max(bl - BR, 0.) / 5.) + .045 * exp(-max(bl - BR, 0.) / 20.));
  float s = smoothstep(BR + unit * .7, BR - unit * .7, bl);
  if (s > 0.) { vec2 h = -bd / BR; vec3 n = vec3(h, sqrt(max(1. - dot(h, h), 0.))); c = mix(c, football(n) * (.95 + .75 * max(dot(n, normalize(vec3(-.4, .5, .8))), 0.)), s); }
  c = pow(1. - exp(-c * 1.55), vec3(.88));
  o = vec4(c + (hash(gl_FragCoord.xy + fract(uTime)) - .5) / 200., 1);
}
