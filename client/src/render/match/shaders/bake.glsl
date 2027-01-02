#version 300 es
// Draws the pitch markings and their glow into a texture, once. Every floor shares it.
precision highp float;
in vec2 uv;
out vec4 A;                        // light strip, near glow, wide glow
uniform vec2 uPitchHalf;           // half width, half height
uniform float uCornerRadius;
uniform vec2 uGoal;                // goal half width, goal depth
uniform float uCenterCircleRadius;
uniform vec2 uPenaltyArea;         // depth, half width
uniform vec2 uGoalArea;            // depth, half width
uniform vec2 uPenaltySpot;         // spot distance from endline, arc radius
uniform vec2 uTexHalfSpan;         // half world span covered by UV [0, 1]
#ifdef ELLIPTICAL_FIELD
uniform float uEllGoalLineX;       // straight chord goal-line X offset
uniform vec4 uEllMarkings;         // curvedPenaltyR, curvedGoalR, penaltySpotOffset, penaltyArcR
#endif
vec3 lit;

void strip(float d, float w) {
  w *= .82;
  lit.x = max(lit.x, smoothstep(w + .7, w - .7, d));
  lit.y += w * exp(-d / 5.5) * .11; lit.z += w * exp(-d / 26.) * .022;
}
float box(vec2 p, vec2 c, vec2 h) { vec2 q = abs(p - c) - h; return abs(length(max(q, 0.)) + min(max(q.x, q.y), 0.)); }
float seg(vec2 p, vec2 a, vec2 b) { vec2 q = p - a, e = b - a; return length(q - e * clamp(dot(q, e) / dot(e, e), 0., 1.)); }

#ifdef ELLIPTICAL_FIELD
// First-quadrant closest point on axis-aligned ellipse `ab` (3-iter Chatfield evolute projection).
vec2 closestPointEllipseQ(vec2 q, vec2 ab) {
  vec2 t = vec2(.70710678);
  vec2 c = vec2((ab.x * ab.x - ab.y * ab.y) / ab.x, (ab.y * ab.y - ab.x * ab.x) / ab.y);
  for (int i = 0; i < 3; i++) {
    vec2 x = ab * t;
    vec2 e = c * (t * t * t);
    vec2 r = x - e;
    vec2 qe = q - e;
    float sc = length(r) / max(length(qe), 1e-7);
    vec2 n = clamp((qe * sc + e) / ab, 0., 1.);
    float nl = length(n);
    if (nl > 1e-7) t = n / nl;
  }
  return ab * t;
}

// Galaxy11-inspired elliptical pitch markings: exact elliptical touchline with open chord
// goal mouths, recessed goal pockets, curved penalty & goal areas, centre circle & spots.
void marks(vec2 p) {
  vec2 H = uPitchHalf;
  float goalHalfY = uGoal.x;
  float goalLineX = uEllGoalLineX;
  float goalBackX = goalLineX + uGoal.y;
  float penR = uEllMarkings.x;
  float sixR = uEllMarkings.y;
  float spotX = goalLineX - uEllMarkings.z;
  float arcR = uEllMarkings.w;

  vec2 q = abs(p);
  vec2 cp = closestPointEllipseQ(q, H);
  vec2 normQ = q / H;
  float dEll = (dot(normQ, normQ) < 1. ? -1. : 1.) * length(q - cp);
  float clipPitch = max(dEll, q.x - goalLineX);

  vec2 post = vec2(goalLineX, goalHalfY);
  // Open elliptical boundary arc terminating cleanly at each goalpost.
  float touch = cp.y >= goalHalfY ? length(q - cp) : length(q - post);
  // Recessed rectangular goal pocket and straight chord goal line.
  float goal = min(
    seg(q, post, vec2(goalBackX, goalHalfY)),
    seg(q, vec2(goalBackX, goalHalfY), vec2(goalBackX, 0.))
  );
  float mouth = seg(q, vec2(goalLineX, 0.), post);
  // Halfway line and centre circle.
  float mid = seg(q, vec2(0., uCenterCircleRadius), vec2(0., H.y));
  float inner = seg(q, vec2(0., 0.), vec2(0., uCenterCircleRadius));
  float ring = abs(length(p) - uCenterCircleRadius);
  // Curved penalty and goal area arcs centered on each goal mouth, clipped smoothly to pitch.
  float gd = length(q - vec2(goalLineX, 0.));
  float area = length(vec2(abs(gd - penR), max(clipPitch, 0.)));
  float six = length(vec2(abs(gd - sixR), max(clipPitch, 0.)));
  // Penalty spot and curved penalty arc outside the penalty area.
  vec2 s = q - vec2(spotX, 0.);
  float sr = length(s);
  float arcClip = max(penR - gd, max(q.x - spotX, clipPitch));
  float arc = length(vec2(abs(sr - arcR), max(arcClip, 0.)));
  float bow = smoothstep(.55, 1., -s.x / max(sr, 1.));
  float spot = sr, kick = length(p);
  float postDot = max(length(q - post) - 3.2, 0.);

  float wT = 2.6, wM = 1.3, wR = 3.6, wA = 1.5, wS = 1.1, wB = mix(1., 3.2, bow);
  strip(touch, wT); strip(goal, 2.); strip(mouth, 1.3); strip(postDot, 1.4);
  strip(mid, wM); strip(inner, 1.); strip(ring, wR);
  strip(area, wA); strip(six, wS); strip(arc, wB);
  strip(max(spot - 2.5, 0.), 1.2); strip(max(kick - 4., 0.), 1.4);
}
#else
// Every marking of a pitch, as a distance and a width driven by field uniforms.
void marks(vec2 p) {
  vec2 H = uPitchHalf;
  float cr = uCornerRadius;
  float goalHalfY = uGoal.x;
  float goalBackX = H.x + uGoal.y;
  float penX = H.x - uPenaltyArea.x;
  float sixX = H.x - uGoalArea.x;
  float spotX = H.x - uPenaltySpot.x;

  vec2 q = abs(p);
  float touch = box(p, vec2(0), H);
  if (q.y < goalHalfY) touch = min(length(q - vec2(H.x, goalHalfY)), abs(q.y - H.y));
  vec2 k = q - (H - cr);
  if (cr > 0. && min(k.x, k.y) > 0.) touch = abs(length(k) - cr);
  float goal = min(seg(q, vec2(H.x, goalHalfY), vec2(goalBackX, goalHalfY)), seg(q, vec2(goalBackX, goalHalfY), vec2(goalBackX, 0.)));
  float mouth = seg(q, vec2(H.x, 0.), vec2(H.x, goalHalfY));
  float mid = seg(q, vec2(0., uCenterCircleRadius), vec2(0., H.y));
  float inner = seg(q, vec2(0., 0.), vec2(0., uCenterCircleRadius));
  float ring = abs(length(p) - uCenterCircleRadius);
  float area = min(seg(q, vec2(penX, 0.), vec2(penX, uPenaltyArea.y)), seg(q, vec2(penX, uPenaltyArea.y), vec2(H.x, uPenaltyArea.y)));
  float six = min(seg(q, vec2(sixX, 0.), vec2(sixX, uGoalArea.y)), seg(q, vec2(sixX, uGoalArea.y), vec2(H.x, uGoalArea.y)));
  vec2 s = q - vec2(spotX, 0.);
  float r = length(s), arc = q.x < penX ? abs(r - uPenaltySpot.y) : 1e3;
  float bow = smoothstep(.60, 1., -s.x / max(r, 1.));       // 1 at the middle of the D, 0 at its tips
  float spot = length(s), kick = length(p);
  float wT = 2.6, wM = 1.3, wR = 3.6, wA = 1.5, wS = 1.1, wB = mix(1., 3.2, bow);
  strip(touch, wT); strip(goal, 2.); strip(mouth, 1.2); strip(mid, wM); strip(inner, 1.);
  strip(ring, wR); strip(area, wA); strip(six, wS); strip(arc, wB);
  strip(max(spot - 2.5, 0.), 1.2); strip(max(kick - 4., 0.), 1.4);
}
#endif
void main() {
  lit = vec3(0); marks((uv * 2. - 1.) * uTexHalfSpan);
  A = vec4(lit.x, sqrt(clamp(lit.yz, 0., 1.)), 1);
}
