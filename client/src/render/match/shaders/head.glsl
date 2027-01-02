#version 300 es
precision highp float;
uniform sampler2D uA, uTrail, uCrowd;
uniform vec2 uMid;            // centre of the canvas, in pixels
uniform float uZoom, uTime;
uniform vec3 uGlow, uEdge;    // colour of the markings, colour of the boundary
uniform vec4 uMen[6];         // x, y, team (0 orange, 1 blue), 1 when it is yours
uniform vec2 uFace[6];
uniform vec3 uBall;
uniform mat3 uSpin;
uniform vec4 uWave;           // x of the goal, radius, strength, team
// Field visual geometry uniforms (supplied once from FieldVisualDefinition)
uniform vec2 uPitchHalf;      // half width, half height
uniform float uCornerRadius;
uniform vec2 uGoal;           // goal half width, goal depth
uniform vec2 uTexSpan;        // world span mapped onto markings & trail UV [0, 1]
uniform vec2 uTexClip;        // half-extent clip window for markings & trail UVs
uniform vec2 uFloorTile;      // glass slab tile width, height
uniform vec4 uApronFade;      // outerX, innerX, outerY, innerY
uniform vec2 uDuskHalf;       // post-match dusk box half width, half height
uniform vec3 uBowl;           // bowlHalfX, bowlHalfY, bowlCornerRadius
uniform vec2 uCrowdGeom;      // quarterLength, seatSpacing
uniform vec3 uCrowdAisles;    // quadrant aisle column indices
uniform vec2 uEntityRadii;    // playerRadius, ballRadius
#ifdef ELLIPTICAL_FIELD
// Elliptical stadium uniforms (uploaded once from FieldVisualDefinition.elliptical)
uniform float uEllGoalLineX;       // straight chord goal-line X offset
uniform vec2 uEllApronRadii;       // independent apron ellipse semi-axes
uniform vec2 uEllBowlRadii;        // independent inner stadium bowl semi-axes
uniform vec2 uEllOuterRimRadii;    // independent outer stadium roof/enclosure semi-axes
uniform vec3 uEllBowlArc;          // bowlPerimeter, c2, c4 Fourier arc-length coefficients
uniform vec3 uEllArchitecture;     // radialAisleCount, radialAisleWidth, perimeterLightCount
uniform vec4 uEllTiers;            // tier0Inner, tier0Outer, tier1Inner, tier1Outer
uniform vec3 uEllTierUpper;        // tier2Inner, tier2Outer, mowingStripeWidth
uniform vec3 uEllRimGlow;          // illuminated inner stadium bowl LED ribbon RGB
#endif
out vec4 o;
const vec3 ORANGE = vec3(1., .36, .04), BLUE = vec3(.08, .34, 1.), COOL = vec3(.80, .95, 1.);
const float PI = 3.14159265;
float unit;                   // pitch units per pixel
vec3 team(float t) { return t < .5 ? ORANGE : BLUE; }
float hash(vec2 p) { vec3 q = fract(vec3(p.xyx) * .1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
float noise(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f); return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + 1.), f.x), f.y); }
#ifdef ELLIPTICAL_FIELD
// Fast analytical first-order signed distance to ellipse `ab` (exact zero & unit gradient on boundary).
float sdEllipseFast(vec2 p, vec2 ab) {
  float k0 = length(p / ab);
  float k1 = length(p / (ab * ab));
  return k0 * (k0 - 1.) / max(k1, 1e-7);
}
// First-quadrant exact closest-point solver on ellipse `ab`: returns (signedDist, cosPhi, sinPhi).
vec3 ellipseClosestQ(vec2 q, vec2 ab) {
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
  vec2 cp = ab * t;
  vec2 normQ = q / ab;
  float sd = (dot(normQ, normQ) < 1. ? -1. : 1.) * length(q - cp);
  return vec3(sd, t.x, t.y);
}
#endif
