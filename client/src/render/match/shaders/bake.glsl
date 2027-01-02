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
vec3 lit;

void strip(float d, float w) {
  w *= .82;
  lit.x = max(lit.x, smoothstep(w + .7, w - .7, d));
  lit.y += w * exp(-d / 5.5) * .11; lit.z += w * exp(-d / 26.) * .022;
}
float box(vec2 p, vec2 c, vec2 h) { vec2 q = abs(p - c) - h; return abs(length(max(q, 0.)) + min(max(q.x, q.y), 0.)); }
float seg(vec2 p, vec2 a, vec2 b) { vec2 q = p - a, e = b - a; return length(q - e * clamp(dot(q, e) / dot(e, e), 0., 1.)); }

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
void main() {
  lit = vec3(0); marks((uv * 2. - 1.) * uTexHalfSpan);
  A = vec4(lit.x, sqrt(clamp(lit.yz, 0., 1.)), 1);
}
