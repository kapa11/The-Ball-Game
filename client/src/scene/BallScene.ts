/*
  The ball and the hexagon wall behind the login and main pages. It knows nothing
  about the page: tell it which screen is showing and it does the rest.

    const scene = new BallScene(canvas, { colour: "cyan" });
    scene.ok                                    false without WebGL; the page must still work without it
    scene.resize(width, height, ratio, words)   the canvas's size on the page, and where the words end, in CSS pixels
    scene.show({ view: "home", choice: 1 })     any field of BallScreen; the ones left out keep their value
    scene.pointer(x, y) / scene.pointerOut()    pointer position, -1 to 1 each way, y up
    scene.grab(x, y) / scene.release()          dragging the ball, in pixels
    scene.setColour("orange")
    scene.pause() / scene.resume()              stop and start drawing, for example during a match
    scene.destroy()                             stop for good and free the graphics memory
*/

type Vec3 = [number, number, number];
type Quat = [number, number, number, number];

// Small vector and quaternion helpers.
const V = {
    add: (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]],
    mul: (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s],
    dot: (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2],
    cross: (a: Vec3, b: Vec3): Vec3 => [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ],
    norm: (a: Vec3): Vec3 => {
        const l = Math.hypot(a[0], a[1], a[2]) || 1;
        return [a[0] / l, a[1] / l, a[2] / l];
    },
    mix: (a: Vec3, b: Vec3, t: number): Vec3 => [
        a[0] + (b[0] - a[0]) * t,
        a[1] + (b[1] - a[1]) * t,
        a[2] + (b[2] - a[2]) * t,
    ],
};

const Q = {
    axis: (a: Vec3, t: number): Quat => {
        const s = Math.sin(t / 2);
        return [a[0] * s, a[1] * s, a[2] * s, Math.cos(t / 2)];
    },
    mul: (a: Quat, b: Quat): Quat => [
        a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
        a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
        a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
        a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
    ],
    rot: (q: Quat, v: Vec3): Vec3 => {
        const u: Vec3 = [q[0], q[1], q[2]];
        const t = V.mul(V.cross(u, v), 2);
        return V.add(V.add(v, V.mul(t, q[3])), V.cross(u, t));
    },
    between: (a: Vec3, b: Vec3): Quat => {
        const c = V.cross(a, b);
        const w = 1 + V.dot(a, b);
        if (w < 1e-4) return [0, 1, 0, 0];
        const l = Math.hypot(c[0], c[1], c[2], w);
        return [c[0] / l, c[1] / l, c[2] / l, w / l];
    },
    slerp: (a: Quat, b: Quat, t: number): Quat => {
        const d = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
        const s = d < 0 ? -1 : 1;
        const r = a.map((v, i) => v + (b[i] * s - v) * t);
        const l = Math.hypot(r[0], r[1], r[2], r[3]);
        return [r[0] / l, r[1] / l, r[2] / l, r[3] / l];
    },
};

export type BallColour = "cyan" | "orange" | "green" | "yellow";

// The ball's four colours. Change DEFAULT_COLOUR to change the ball everywhere.
export const BALL_COLOURS: Record<BallColour, { name: string; css: string; seam: Vec3 }> = {
    cyan: { name: "Cyan", css: "#78dcee", seam: [0.42, 0.8, 0.88] },
    orange: { name: "Orange", css: "#f0781e", seam: [0.9, 0.41, 0.1] },
    green: { name: "Green", css: "#52e05a", seam: [0.29, 0.84, 0.32] },
    yellow: { name: "Yellow", css: "#f0cc34", seam: [0.91, 0.76, 0.17] },
};
export const DEFAULT_COLOUR: BallColour = "cyan";

// Every other colour in the scene, as red, green and blue from 0 to 1.
const C = {
    // The ball's hexagons and pentagons.
    six: [0.03, 0.034, 0.042] as Vec3,
    five: [0.058, 0.066, 0.08] as Vec3,
    // Team panels, and how far the other panels step back when teams show.
    red: [0.52, 0.13, 0.14] as Vec3,
    blue: [0.17, 0.36, 0.6] as Vec3,
    calm: [0.03, 0.034, 0.042] as Vec3,
    back: 0.5,
    // Light on the ball.
    key: [1, 1.02, 1.05] as Vec3,
    rim: [0.36, 0.43, 0.5] as Vec3,
    shine: [0.62, 0.7, 0.78] as Vec3,
    gloss: 1,
    // Haze and dust.
    lo: [0.034, 0.039, 0.047] as Vec3,
    mid: [0.04, 0.047, 0.057] as Vec3,
    dust: [0.62, 0.72, 0.8] as Vec3,
    // Unlit tiles.
    wall0: [0.026, 0.03, 0.037] as Vec3,
    wall1: [0.048, 0.055, 0.066] as Vec3,
    low: [0.07, 0.08, 0.1] as Vec3,
    // Pitch lines, light under the pointer, dimming behind words.
    line: [0.62, 0.72, 0.8] as Vec3,
    mouse: [0.03, 0.036, 0.044] as Vec3,
    hush: "0.40",
    // Tile lights, in blending order.
    neon: [
        [0.95, 0.4, 0.08],
        [0.92, 0.76, 0.16],
        [0.74, 0.88, 0.96],
        [0.12, 0.72, 0.88],
        [0.22, 0.82, 0.3],
    ] as Vec3[],
    // Game of Life generations a second.
    rate: 6,
};
const glv = (a: Vec3): string => `vec3(${a.map((v) => v.toFixed(3)).join(",")})`;

// The wall is measured in units: 80 pixels each in the 1280 by 720 design.
const LENS = 0.2867;
const HALF_HEIGHT = 4.5;
/** Wall units across for one unit sideways at a distance of one, in the ball's own space. */
const FOCUS = HALF_HEIGHT / LENS;
/** Wall units for each unit of the ball's own space, at the ball's distance. */
const WALL_PER_WORLD = 2.53;

// The camera looks straight at the ball, from a little above and to its left.
const EYE: Vec3 = [0, 0.5, 6.2];
const BALL_AT: Vec3 = [1.42, 0.06, 0];
const TO_BALL = V.add(BALL_AT, V.mul(EYE, -1));
const DISTANCE = Math.hypot(...TO_BALL);
const FORWARD = V.norm(TO_BALL);
const RIGHT = V.norm(V.cross(FORWARD, [0, 1, 0]));
const UP = V.cross(RIGHT, FORWARD);

/** How far from the ball's centre, in wall units, something this far out can reach on screen. */
const reach = (out: number): number =>
    (FOCUS * out) / Math.sqrt(Math.max(1, DISTANCE * DISTANCE - out * out));

// Sizes in CSS pixels, so browser zoom changes the ball along with the words.
const BALL_MAX = 440;
/** The clear strip kept round the floating panels, as a part of the window's height. */
const MARGIN = 0.04;
/** The furthest back the camera needs to sit when there is plenty of room. */
const APART_MAX = 0.8;
/** Where the ball sits across a window with room to spare. */
const BALL_ACROSS = 0.7245;
/** Where the light rests when there is no pointer, from the ball's centre, in wall units. */
const REST: [number, number] = [-3.6, 0.25];

/** From the middle of a panel to its corners. */
const CORNER = { five: 0.34, six: 0.4 };
/** The space a panel needs around it: floating, when it can tumble, and in its place on the ball. */
const ROOM = { five: 0.4, six: 0.45, fiveSeated: 0.28, sixSeated: 0.34 };
/** How firmly loose panels push each other away. */
const KEEP_APART = 12;
/** 1 brings a panel straight in. Higher lines it up over its place sooner. */
const LINE_UP = 2;
const IDLE_AFTER_MS = 60_000;

// The Game of Life grid. Both sizes are powers of two, so the texture can repeat.
const COLS = 128;
const ROWS = 64;

export type BallView =
    | "signin"
    | "signup"
    | "home"
    | "create"
    | "join"
    | "history"
    | "ready";

export interface BallScreen {
    view: BallView;
    /** Letters typed on this screen: gathers the ball at login, lifts panels when joining. */
    typed: number;
    /** Menu item, 0 to 3. */
    choice: number;
    /** Row in match history. */
    match: number;
    /** That row's panel colour: 0 the ball's own, 1 red, 2 blue. */
    team: 0 | 1 | 2;
    /** Players a side: 1, 2 or 3. */
    teamSize: number;
}

export interface BallSceneOptions {
    colour?: BallColour;
    /** Called when WebGL is lost or comes back while the page is open. */
    onAvailable?: (ok: boolean) => void;
}

interface PanelShape {
    c: Vec3;
    pts: Vec3[];
    five: boolean;
}

interface Panel {
    c: Vec3;
    five: boolean;
    /** Where the panel's triangles start in the vertex buffer, and how many vertices it has. */
    first: number;
    n: number;
    /** Where the panel floats when the ball is apart, measured from its place on the ball. */
    home: Vec3;
    ax: Vec3;
    a0: number;
    ph: number;
    /** How far it has gathered onto the ball, 0 to 1, and how fast that is changing. */
    g: number;
    gv: number;
    lift: number;
    push: Vec3;
    pv: Vec3;
    lit: number;
    rest: Vec3;
    tint: Vec3;
    line: Vec3;
}

interface Program {
    p: WebGLProgram;
    u: Record<string, WebGLUniformLocation | null>;
    a: (name: string) => number;
}

interface Plan {
    /** The turn to settle on, or null to keep turning slowly. */
    q: Quat | null;
    /** Lifted panels: how far, and which team colour. */
    up: Map<Panel, [number, 0 | 1 | 2]>;
    gather: number;
}

interface Graphics {
    gl: WebGLRenderingContext;
    room: Program;
    skin: Program;
    dust: Program;
    panels: WebGLBuffer;
    quad: WebGLBuffer;
    motes: WebGLBuffer;
    life: WebGLTexture;
}

/** The ball's 12 pentagons and 20 hexagons, on a sphere of radius 1. */
function panelShapes(): PanelShape[] {
    const p = (1 + Math.sqrt(5)) / 2;
    const v: Vec3[] = [];
    for (const a of [-1, 1]) for (const b of [-p, p]) v.push([0, a, b], [a, b, 0], [b, 0, a]);

    const adj = (i: number, j: number): boolean => {
        const d = V.add(v[i], V.mul(v[j], -1));
        return Math.abs(V.dot(d, d) - 4) < 0.01;
    };
    const third = (i: number, j: number): Vec3 =>
        V.norm(V.add(V.mul(v[i], 2 / 3), V.mul(v[j], 1 / 3)));
    const ring = (centre: Vec3, pts: Vec3[], five: boolean): PanelShape => {
        const n = V.norm(centre);
        const u = V.norm(V.add(pts[0], V.mul(n, -V.dot(pts[0], n))));
        const w = V.cross(n, u);
        const angle = (q: Vec3) => Math.atan2(V.dot(q, w), V.dot(q, u));
        return { c: n, pts: [...pts].sort((a, b) => angle(a) - angle(b)), five };
    };

    const out: PanelShape[] = [];
    const all = [...Array(12).keys()];
    for (const i of all) {
        out.push(ring(v[i], all.filter((j) => adj(i, j)).map((j) => third(i, j)), true));
    }
    for (let i = 0; i < 12; i++) {
        for (let j = i + 1; j < 12; j++) {
            for (let k = j + 1; k < 12; k++) {
                if (!adj(i, j) || !adj(j, k) || !adj(i, k)) continue;
                const corners = [
                    third(i, j), third(j, i), third(j, k),
                    third(k, j), third(k, i), third(i, k),
                ];
                out.push(ring(V.add(V.add(v[i], v[j]), v[k]), corners, false));
            }
        }
    }
    return out;
}

/** Adds one padded leather panel to `data`: a domed face with a soft edge, its sides and its back. */
function addPanelMesh(p: PanelShape, data: number[]): { first: number; n: number } {
    const N = 9;
    const K = 6;
    const first = data.length / 7;
    const n = p.pts.length;
    const at = (e: number, a: number, r: number): Vec3 =>
        V.norm(V.mix(p.c, V.mix(p.pts[e], p.pts[(e + 1) % n], a), r * 0.965));
    const top = (e: number, a: number, r: number): Vec3 =>
        V.mul(at(e, a, r), 1 + 0.035 * (1 - Math.pow(r, 6)) - 0.02 * Math.pow(r, 14));
    const normal = (e: number, a: number, r: number): Vec3 => {
        const q = at(e, a, r);
        const o = V.add(q, V.mul(p.c, -V.dot(q, p.c)));
        return V.norm(V.add(q, V.mul(V.norm(o), 1.1 * Math.pow(r, 9))));
    };
    const put = (P: Vec3, M: Vec3, r: number) => data.push(...P, ...M, r);

    for (let e = 0; e < n; e++) {
        for (let i = 0; i < K; i++) {
            const a0 = i / K;
            const a1 = (i + 1) / K;
            for (let j = 0; j < N; j++) {
                const r0 = Math.pow(j / N, 0.7);
                const r1 = Math.pow((j + 1) / N, 0.7);
                const corners = [[a0, r0], [a0, r1], [a1, r1], [a0, r0], [a1, r1], [a1, r0]];
                for (const [a, r] of corners) put(top(e, a, r), normal(e, a, r), r);
            }
            const side = V.norm(V.add(V.mix(p.pts[e], p.pts[(e + 1) % n], 0.5), V.mul(p.c, -1)));
            const T0 = top(e, a0, 1);
            const T1 = top(e, a1, 1);
            const B0 = V.mul(at(e, a0, 1), 0.87);
            const B1 = V.mul(at(e, a1, 1), 0.87);
            for (const q of [T0, B0, B1, T0, B1, T1]) put(q, side, 2);
            for (const q of [B0, V.mul(p.c, 0.87), B1]) put(q, V.mul(p.c, -1), 0);
        }
    }
    return { first, n: data.length / 7 - first };
}

const HAZE = `
vec3 haze(vec2 uv){ vec3 lo=${glv(C.lo)}, mid=${glv(C.mid)}; float h=exp(-pow((uv.y-.10)*2.1,2.)); float s=exp(-dot((uv-vec2(.36,.14))*vec2(.75,1.2),(uv-vec2(.36,.14))*vec2(.75,1.2))); return lo+mid*h*(.42+.58*s); }
float grain(vec2 p){ return fract(sin(dot(p,vec2(12.9898,78.233)))*43758.5453)/255.; }`;

// The wall is flat, like a print behind the ball. The ball's centre is at 'home'.
const WALL = `
// The Game of Life on lit tiles, mirrored about the ball.
uniform sampler2D life;
float chance(vec2 i){ vec3 h=fract(vec3(i.xyx)*vec3(.1031,.1030,.0973)); h+=dot(h,h.yzx+33.33); return fract((h.x+h.y)*h.z); }
// The film's five lights, in an order where every step between neighbours is a clean one.
vec3 light(float k){ k=clamp(k,0.,1.)*4.; vec3 a=${glv(C.neon[0])}, b=${glv(C.neon[1])}, c=${glv(C.neon[2])}, d=${glv(C.neon[3])}, e=${glv(C.neon[4])};
  return k<1.?mix(a,b,k):k<2.?mix(b,c,k-1.):k<3.?mix(c,d,k-2.):mix(d,e,k-3.); }
vec3 back(vec2 p,vec2 home){
  vec2 g=(p-home)*vec2(1.,-1.), id, at, e; float tile, core, facet=0.;
  // Flat-topped hexagons, like the ball's own panels.
  vec2 q=g/.150; vec3 h=vec3(q.x*.66667,0.,-q.x*.33333+q.y*.57735); h.y=-h.x-h.z; vec3 n=floor(h+.5), d=abs(n-h);
  if(d.x>d.y&&d.x>d.z) n.x=-n.y-n.z; else if(d.y<=d.z) n.z=-n.x-n.y;
  at=vec2(1.5*n.x,1.73205*(n.z+n.x*.5)); e=q-at; id=vec2(n.x,n.z+(n.x-mod(n.x,2.))*.5); vec2 a=abs(e);
  float edge=max(a.y,a.x*.86603+a.y*.5); tile=1.-smoothstep(.745,.800,edge); core=1.-edge; at*=.150;
  facet=chance(id*7.+floor(atan(e.y,e.x)/1.0472)+3.)-.5; vec2 cell=id;
  vec2 key=vec2(abs(at.x)*50.,id.y); float own=chance(floor(key+.5));
  vec4 L=texture2D(life,(cell+vec2(64.,32.)+.5)/vec2(128.,64.)); float on=L.r;
  vec3 stone=mix(${glv(C.wall0)},${glv(C.wall1)},smoothstep(-6.,5.,p.y));
  // Every tile has its own tone, and a slow light rolls over them like cloth.
  float roll=sin(at.x*.55+at.y*.8+t*.16+sin(at.y*.6-t*.11)*1.3);
  vec3 c=stone*(.89+.23*own+.055*roll+facet*.05); c=mix(c,c*.6+${glv(C.low)}*.4,.16*step(.72,own));
  // A lit tile glows from behind: brighter in the middle, with a little light in the gap around it.
  // Its colour comes from a wide, slow drift across the wall, so neighbours are close and nothing jumps.
  vec2 far=vec2(abs(at.x),at.y); float k=.5+.34*sin(far.x*.36+t*.045+1.6*sin(far.y*.24-t*.031))+.26*sin(far.y*.44-far.x*.20-t*.037+2.1)+(own-.5)*.06;
  vec3 warm=light(k)*(.62+.38*L.g);
  c=mix(stone*.78,c,tile);
  // Between the lit tiles the wall keeps a faint tint, stronger the closer it is to a light.
  float spill=L.b*.773; spill*=spill; c+=light(k)*(.060+.80*spill)*mix(.60,1.,tile)*(.82+.36*own)*(1.-.6*on);
  return c+(warm-c)*on*.92*mix(.12,.30+.16*core,tile); }`;

const ROOM_VERTEX = `attribute vec2 q; varying vec2 uv; void main(){ uv=q; gl_Position=vec4(q,0.,1.); }`;
// 'page' is half the window in wall units. 'words' is where the words end, from -1 to 1 across the window,
// and 'soft' is how gently the wall brightens after them. 'side' is 1 with the words beside the ball, 0 over it.
const ROOM_FRAGMENT = `${HAZE}
varying vec2 uv; uniform vec2 home; uniform vec2 page; uniform float side; uniform float words; uniform vec2 soft; uniform vec3 mouse; uniform float t;
${WALL}
void main(){
  vec2 p=uv*page; vec3 c=back(p,home);
  // The centre circle and halfway line, drawn flat round the ball.
  float r=length(p-home), ring=1.-smoothstep(.010,.024,abs(r-3.55)), half_=1.-smoothstep(.010,.024,abs(p.x-home.x));
  c=mix(c,${glv(C.line)},max(ring,half_*step(3.55,r))*.10);
  // A little light under the pointer.
  c+=${glv(C.mouse)}*.55*exp(-dot(p-mouse.xy,p-mouse.xy)*.35)*mouse.z;
  float hush=mix(1.,1.-smoothstep(words-soft.x,words+soft.y,uv.x),side); c=mix(c,mix(mix(${glv(C.wall0)},${glv(C.wall1)},.5),c,${C.hush}),hush*.95);
  gl_FragColor=vec4(c+grain(gl_FragCoord.xy+fract(t)),1.); }`;

const SKIN_VERTEX = `attribute float edge; varying float ed; attribute vec3 pos; attribute vec3 nor; uniform mat4 vp; uniform vec4 q1; uniform vec4 q2; uniform vec3 c; uniform vec3 off; uniform vec3 at; varying vec3 n; varying vec3 w;
vec3 rot(vec4 q,vec3 v){ vec3 t=2.*cross(q.xyz,v); return v+q.w*t+cross(q.xyz,t); }
void main(){ ed=edge; vec3 p=rot(q1,pos-c)+c+off; w=rot(q2,p)+at; n=rot(q2,rot(q1,nor)); gl_Position=vp*vec4(w,1.); }`;
const SKIN_FRAGMENT = `${HAZE}
varying float ed; uniform vec3 line; uniform float gloss; varying vec3 n; varying vec3 w; uniform vec3 eye; uniform vec3 tint; uniform float lit; uniform vec3 lamp; uniform vec2 res; uniform float side; uniform vec2 words;
void main(){ vec3 N=normalize(n), E=normalize(eye-w); vec3 L=normalize(vec3(-.55,.8,.55));
  float k=max(0.,dot(N,L)*.62+.38); k*=k; float sky=.5+.5*N.y; float f=pow(1.-max(0.,dot(N,E)),3.);
  vec3 toL=lamp-w; float p=max(0.,dot(N,normalize(toL))*.7+.3)/(1.+dot(toL,toL)*.55);
  float sp=pow(max(0.,dot(N,normalize(L+E))),26.);
  vec3 c=tint*(${glv(C.key)}*k*1.05+sky*.20+p*.42)+${glv(C.rim)}*f*.34*(.35+sky)+${glv(C.shine)}*sp*.10; c+=tint*lit*.20;
  // Black glass: one soft window of light, and a thin lit line just inside each edge.
  vec3 R=reflect(-E,N); c+=gloss*(vec3(.10,.115,.14)*smoothstep(.25,.95,R.y)+vec3(.20,.22,.25)*pow(max(0.,dot(R,L)),40.));
  float bar=ed>1.5?.16:smoothstep(.785,.805,ed)*(1.-smoothstep(.835,.855,ed)), halo=ed>1.5?0.:.13*smoothstep(.45,.80,ed)*(1.-smoothstep(.84,1.,ed)); c=mix(c,line,bar)+line*halo;
  vec2 uv=gl_FragCoord.xy/res*2.-1.; float far=1.-exp(-max(0.,eye.z-w.z-5.6)*.26);
  c=mix(c,haze(uv),clamp(far,0.,.86));
  // Dimmer wherever words sit on top of it.
  float under=mix(1.,1.-smoothstep(words.x,words.y,uv.x),side);
  gl_FragColor=vec4(c*mix(1.,.27,under)+grain(gl_FragCoord.xy),1.); }`;

const DUST_VERTEX = `attribute vec3 pos; uniform mat4 vp; uniform float size; varying float a; void main(){ gl_Position=vp*vec4(pos,1.); gl_PointSize=size/gl_Position.w; a=.30/(1.+abs(gl_Position.w-6.)*.4); }`;
const DUST_FRAGMENT = `varying float a; void main(){ float d=length(gl_PointCoord-.5)*2.; gl_FragColor=vec4(${glv(C.dust)},a*smoothstep(1.,.0,d)); }`;

function compile(gl: WebGLRenderingContext, vertex: string, fragment: string): Program {
    const p = gl.createProgram();
    const parts: [number, string][] = [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]];
    for (const [type, source] of parts) {
        const shader = gl.createShader(type);
        if (!shader) throw new Error("Could not create a shader");
        gl.shaderSource(shader, `precision highp float;\n${source}`);
        gl.compileShader(shader);
        if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
            throw new Error(gl.getShaderInfoLog(shader) || "Could not compile a shader");
        }
        gl.attachShader(p, shader);
        gl.deleteShader(shader);
    }
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
        throw new Error(gl.getProgramInfoLog(p) || "Could not link the shaders");
    }

    const u: Program["u"] = {};
    const count = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS) as number;
    for (let i = 0; i < count; i++) {
        const info = gl.getActiveUniform(p, i);
        if (info) u[info.name] = gl.getUniformLocation(p, info.name);
    }
    return { p, u, a: (name) => gl.getAttribLocation(p, name) };
}

/** Repeatable random numbers from 0 to 1, so the ball and wall look the same on every visit. */
function randomFrom(seed: number): () => number {
    return () => (seed = (seed * 16807) % 2147483647) / 2147483647;
}

export class BallScene {
    /** False without WebGL. The page must still work without the scene. */
    public ok = false;

    private readonly canvas: HTMLCanvasElement;
    private readonly onAvailable: ((ok: boolean) => void) | undefined;
    private readonly motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    private readonly screen: BallScreen = {
        view: "signin",
        typed: 0,
        choice: 0,
        match: 0,
        team: 0,
        teamSize: 2,
    };
    private seam: Vec3;
    private graphics: Graphics | null = null;

    // The window.
    private cssWidth = 1280;
    private cssHeight = 720;
    private pixelRatio = 1;
    /** Where the words end, in CSS pixels from the left. */
    private wordsEnd = 576;
    /** Lowered when the graphics card can't keep up. */
    private quality = 1;
    private slowFor = 0;
    /** CSS pixels for each wall unit, and half the window in wall units. */
    private unit = 72;
    private page: [number, number] = [8.9, 5];
    /** 1 with the words beside the ball, 0 with the words over it. */
    private side = 1;
    /** The ball's centre on the wall, and how far from it panels may float, in wall units. */
    private centre: [number, number] = [4, 0];
    private roomy = 4.6;
    /** The camera: 1 for the whole ball, less when it sits further back for floating panels. */
    private closeness = 0;

    // The ball.
    private panels: Panel[] = [];
    private byOrder: Panel[] = [];
    private faces: Panel[] = [];
    private motes: Quat[] = [];
    private q: Quat = Q.axis(V.norm([0.4, 1, 0.1]), 0.6);
    private at: Vec3 = [...BALL_AT];
    private settle = 0;
    private spin: [number, number] = [0, 0];

    // The pointer.
    // Both are measured from the ball's centre, in wall units.
    private want: [number, number] = [...REST];
    private ptr: [number, number] = [...REST];
    private near = false;
    private mouse = 0;
    private drag: [number, number] | null = null;
    private dragged = -1e9;

    // Time.
    private t = 0;
    private pace = 1;
    private prev = 0;
    private touched = 0;
    private raf = 0;
    private paused = false;
    private dead = false;

    // The Game of Life.
    private readonly random = randomFrom(7);
    private cells = new Uint8Array(COLS * ROWS);
    private readonly age = new Uint8Array(COLS * ROWS);
    private readonly glow = new Float32Array(COLS * ROWS);
    private spill = new Float32Array(COLS * ROWS);
    private readonly pixels = new Uint8Array(COLS * ROWS * 4);
    private beat = 0;
    private leak = 0;
    private bornAt: [number, number] = [9, 9];
    private bornT = -9;

    constructor(canvas: HTMLCanvasElement, options: BallSceneOptions = {}) {
        this.canvas = canvas;
        this.onAvailable = options.onAvailable;
        this.seam = BALL_COLOURS[options.colour ?? DEFAULT_COLOUR].seam;

        const data = this.buildBall();
        if (!this.connect(data)) return;

        for (let i = 0; i < 60; i++) this.colonyAnywhere();
        for (let i = 0; i < 70; i++) {
            this.generation();
            this.fade(0.16);
        }
        this.layout();
        for (let i = 0; i < 260; i++) this.step(1 / 40);

        this.motion.addEventListener("change", this.onMotionChange);
        canvas.addEventListener("webglcontextlost", this.onContextLost);
        canvas.addEventListener("webglcontextrestored", this.onContextRestored);
        this.paint();
        this.wake();
    }

    /* ---- What the page calls ---- */

    public show(next: Partial<BallScreen>): void {
        if (next.view === "home" && this.screen.view !== "home") this.settle = 0;
        Object.assign(this.screen, next);
        this.wake();
    }

    public setColour(colour: BallColour): void {
        this.seam = BALL_COLOURS[colour].seam;
        this.wake();
    }

    /** Fits the picture to the canvas's size on the page. */
    public resize(width: number, height: number, pixelRatio: number, wordsEnd: number): void {
        if (width < 1 || height < 1) return;
        this.cssWidth = width;
        this.cssHeight = height;
        this.pixelRatio = Math.min(2, Math.max(1, pixelRatio));
        this.wordsEnd = wordsEnd;
        this.layout();
        // Resizing wipes the canvas, so draw again at once.
        if (!this.paused) this.paint();
    }

    public pointer(x: number, y: number): void {
        // With reduced motion the picture stays still, so the pointer moves nothing.
        if (this.motion.matches) return;
        this.want = [x * this.page[0] - this.centre[0], y * this.page[1] - this.centre[1]];
        this.near = true;
        this.wake();
    }

    public pointerOut(): void {
        if (!this.near) return;
        this.want = [...REST];
        this.near = false;
        this.wake();
    }

    public grab(x: number, y: number): void {
        if (this.motion.matches) return;
        if (this.drag) {
            const dx = x - this.drag[0];
            const dy = y - this.drag[1];
            this.spin = [dy * 0.16 + this.spin[0] * 0.5, dx * 0.16 + this.spin[1] * 0.5];
        }
        this.drag = [x, y];
        this.dragged = performance.now();
        this.wake();
    }

    public release(): void {
        this.drag = null;
    }

    public pause(): void {
        this.paused = true;
        this.stop();
    }

    public resume(): void {
        if (!this.paused) return;
        this.paused = false;
        this.paint();
        this.wake();
    }

    public destroy(): void {
        this.pause();
        this.dead = true;
        this.motion.removeEventListener("change", this.onMotionChange);
        this.canvas.removeEventListener("webglcontextlost", this.onContextLost);
        this.canvas.removeEventListener("webglcontextrestored", this.onContextRestored);
        this.graphics?.gl.getExtension("WEBGL_lose_context")?.loseContext();
        this.graphics = null;
        this.ok = false;
    }

    /** Counts as activity: draws again if the scene had gone quiet. */
    public wake(): void {
        this.touched = performance.now();
        if (this.raf || this.dead || this.paused || !this.graphics) return;
        this.prev = this.touched;
        this.raf = requestAnimationFrame(this.frame);
    }

    /* ---- Drawing over time ---- */

    private readonly frame = (now: number): void => {
        this.raf = requestAnimationFrame(this.frame);
        const real = Math.max(0, (now - this.prev) / 1000);
        this.prev = now;

        // Reduced motion: jump straight to the finished picture and stop.
        if (this.motion.matches) {
            for (let i = 0; i < 200; i++) this.step(1 / 40, true);
            this.paint();
            this.stop();
            return;
        }

        // Left alone for a minute, it eases to a stop. The pointer or a key brings it back.
        const left = now - this.touched > IDLE_AFTER_MS;
        this.pace += ((left ? 0 : 1) - this.pace) * (1 - Math.exp(-Math.min(0.5, real) * 1.8));
        if (left && this.pace < 0.01) {
            this.stop();
            return;
        }

        this.watchSpeed(real);
        this.step(Math.min(0.05, real) * this.pace);
        this.paint();
    };

    private stop(): void {
        cancelAnimationFrame(this.raf);
        this.raf = 0;
    }

    /** Draws fewer pixels if frames have been slow for a second and a half. */
    private watchSpeed(real: number): void {
        // A very long gap is a hidden tab or a busy page, not a slow graphics card.
        if (real > 0.25) return;
        this.slowFor = real > 0.026 ? this.slowFor + real : Math.max(0, this.slowFor - real * 2);
        if (this.slowFor > 1.5 && this.quality > 0.4) {
            this.quality *= 0.75;
            this.slowFor = 0;
            this.layout();
        }
    }

    private readonly onMotionChange = (): void => {
        this.want = [...REST];
        this.near = false;
        this.drag = null;
        this.spin = [0, 0];
        this.wake();
    };

    private readonly onContextLost = (event: Event): void => {
        // Without this the browser never gives the context back.
        event.preventDefault();
        this.stop();
        this.graphics = null;
        this.ok = false;
        this.onAvailable?.(false);
    };

    private readonly onContextRestored = (): void => {
        if (this.dead || !this.connect(this.buildBall())) return;
        this.fade(0);
        for (let i = 0; i < 260; i++) this.step(1 / 40, true);
        this.onAvailable?.(true);
        if (!this.paused) {
            this.paint();
            this.wake();
        }
    };

    /* ---- Setting up ---- */

    /** Makes the panels and returns their triangles. */
    private buildBall(): number[] {
        const random = randomFrom(11);
        const data: number[] = [];
        this.panels = panelShapes().map((shape) => {
            const { first, n } = addPanelMesh(shape, data);
            const jitter: Vec3 = [
                (random() - 0.5) * 0.7,
                (random() - 0.5) * 0.7,
                (random() - 0.5) * 0.7,
            ];
            const dir = V.norm(V.add(shape.c, jitter));
            const far = 1.34 + random() * 0.62;
            const colour = shape.five ? C.five : C.six;
            const panel: Panel = {
                c: shape.c,
                five: shape.five,
                first,
                n,
                home: V.add(V.mul(dir, far), V.mul(shape.c, -1)),
                ax: V.norm([random() - 0.5, random() - 0.5, random() - 0.5]),
                a0: (random() - 0.5) * 2.2,
                ph: random() * 6.28,
                g: 0,
                gv: 0,
                lift: 0,
                push: [0, 0, 0],
                pv: [0, 0, 0],
                lit: 0,
                rest: colour,
                tint: colour,
                line: this.seam,
            };
            // The design drew one more number here. Skipping it would move the dust.
            random();
            return panel;
        });
        this.spaceOut();
        // The nearest panels gather first, so none has to pass through another on its way in.
        const distance = (p: Panel) => Math.hypot(...V.add(p.home, p.c));
        this.byOrder = [...this.panels].sort((a, b) => distance(a) - distance(b));
        this.motes = Array.from({ length: 46 }, () => [
            (random() - 0.5) * 8,
            random() * 3.4 - 1.35,
            (random() - 0.5) * 5,
            random() * 6.28,
        ]);

        // Each menu choice has its own panel, spread round the ball.
        const hexagons = this.panels.filter((p) => !p.five);
        this.faces = [hexagons[2]];
        const closest = (p: Panel) => Math.max(...this.faces.map((k) => V.dot(k.c, p.c)));
        while (this.faces.length < 4) {
            const rest = hexagons.filter((h) => !this.faces.includes(h));
            this.faces.push(rest.sort((a, b) => closest(a) - closest(b))[0]);
        }
        return data;
    }

    /** Moves the floating places apart until no two panels can touch, however they tumble. */
    private spaceOut(): void {
        const spots = this.panels.map((p) => V.add(p.home, p.c));
        const room = this.panels.map((p) => (p.five ? ROOM.five : ROOM.six));
        for (let round = 0; round < 600; round++) {
            for (let i = 0; i < spots.length; i++) {
                for (let j = i + 1; j < spots.length; j++) {
                    const gap = V.add(spots[j], V.mul(spots[i], -1));
                    const l = Math.hypot(...gap) || 1e-6;
                    const need = room[i] + room[j];
                    if (l >= need) continue;
                    const move = V.mul(gap, (need - l) / l / 2);
                    spots[j] = V.add(spots[j], move);
                    spots[i] = V.add(spots[i], V.mul(move, -1));
                }
            }
            // Keep the loose ball about the size it was.
            for (let i = 0; i < spots.length; i++) {
                const l = Math.hypot(...spots[i]);
                spots[i] = V.mul(spots[i], Math.max(1.34, Math.min(2.05, l)) / l);
            }
        }
        this.panels.forEach((p, i) => {
            p.home = V.add(spots[i], V.mul(p.c, -1));
        });
    }

    /** Sets up WebGL. Any failure leaves `ok` false instead of breaking the page. */
    private connect(data: number[]): boolean {
        let gl: WebGLRenderingContext | null = null;
        try {
            gl = this.canvas.getContext("webgl", { antialias: true, alpha: false });
            if (!gl) return false;
            const context = gl;

            const buffer = (values: number[]): WebGLBuffer => {
                const b = context.createBuffer();
                context.bindBuffer(context.ARRAY_BUFFER, b);
                context.bufferData(context.ARRAY_BUFFER, new Float32Array(values), context.DYNAMIC_DRAW);
                return b;
            };
            const life = gl.createTexture();
            gl.bindTexture(gl.TEXTURE_2D, life);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);

            this.graphics = {
                gl,
                room: compile(gl, ROOM_VERTEX, ROOM_FRAGMENT),
                skin: compile(gl, SKIN_VERTEX, SKIN_FRAGMENT),
                dust: compile(gl, DUST_VERTEX, DUST_FRAGMENT),
                panels: buffer(data),
                quad: buffer([-1, -1, 3, -1, -1, 3]),
                motes: buffer(new Array<number>(this.motes.length * 3).fill(0)),
                life,
            };
            this.ok = true;
        } catch (error) {
            console.warn("The background could not start, so the page is showing without it.", error);
            gl?.getExtension("WEBGL_lose_context")?.loseContext();
            this.graphics = null;
            this.ok = false;
        }
        return this.ok;
    }

    /** Works out the sizes from the window. */
    private layout(): void {
        const w = this.cssWidth;
        const h = this.cssHeight;
        const scale = this.pixelRatio * this.quality;
        const width = Math.max(1, Math.round(w * scale));
        const height = Math.max(1, Math.round(h * scale));
        if (this.canvas.width !== width) this.canvas.width = width;
        if (this.canvas.height !== height) this.canvas.height = height;

        // When there is too little room beside the words, the ball moves behind them.
        const margin = MARGIN * h;
        const beside = (w - margin - this.wordsEnd) / 2;
        const s = Math.max(0, Math.min(1, (beside - 150) / 50));
        this.side = s * s * (3 - 2 * s);
        const mix = (behind: number, next: number) => behind + (next - behind) * this.side;

        // The whole ball is about half the window's height, up to a fixed size.
        const ball = Math.min(BALL_MAX, h * 0.5, mix(w * 0.8, beside * 1.8));
        this.unit = ball / 2 / reach(1);
        this.page = [w / 2 / this.unit, h / 2 / this.unit];

        // Floating panels stay inside a circle that fits the space there is.
        const room = Math.min(h / 2 - margin, mix(w / 2 - margin, beside));
        const across = Math.max(this.wordsEnd + room, Math.min(w - margin - room, w * BALL_ACROSS));
        this.centre = [(mix(w / 2, across) - w / 2) / this.unit, 0];
        // Panels never all reach their furthest at once, so this can be a little generous.
        this.roomy = (room * 1.07) / this.unit;
    }

    /* ---- Game of Life ---- */

    private colonyAnywhere(): void {
        this.colony(Math.floor(this.random() * COLS), Math.floor(this.random() * ROWS));
    }

    private colony(x: number, y: number): void {
        // Always in pairs, one on each side of the halfway line. The rules keep the two halves alike from then on.
        const shape = [0, 1, 2, 3, 4].map(() => [
            Math.floor(this.random() * 3),
            Math.floor(this.random() * 3),
        ]);
        for (const [a, b] of shape) {
            const o = ((((y + b) % ROWS) + ROWS) % ROWS) * COLS;
            const c = (((x + a) % COLS) + COLS) % COLS;
            this.cells[o + c] = 1;
            this.cells[o + ((COLS - c) % COLS)] = 1;
        }
    }

    /** Adds up a tile's six neighbours. */
    private around(from: Uint8Array | Float32Array, x: number, y: number): number {
        const up = ((y + ROWS - 1) % ROWS) * COLS;
        const down = ((y + 1) % ROWS) * COLS;
        const o = y * COLS;
        const l = (x + COLS - 1) % COLS;
        const r = (x + 1) % COLS;
        const a = x & 1 ? o : up;
        const b = x & 1 ? down : o;
        return from[up + x] + from[down + x] + from[a + l] + from[b + l] + from[a + r] + from[b + r];
    }

    private generation(): void {
        const now = this.cells;
        const next = new Uint8Array(now.length);
        let alive = 0;
        for (let y = 0; y < ROWS; y++) {
            for (let x = 0; x < COLS; x++) {
                const i = y * COLS + x;
                // Six neighbours: born on 2, lives on with 3 or 4.
                const n = this.around(now, x, y);
                const on = now[i] ? n === 3 || n === 4 : n === 2;
                if (!on) continue;
                next[i] = 1;
                alive++;
                this.age[i] = now[i] ? Math.min(255, this.age[i] + 1) : 0;
            }
        }
        this.cells = next;
        // The rules run dry on their own, so new pairs keep starting.
        for (let k = 0; k < 3; k++) if (alive < 1150 && this.random() < 0.45) this.colonyAnywhere();
    }

    private spread(): void {
        // Light leaks from tile to tile, a little weaker each time, so it thins out instead of stopping.
        const next = new Float32Array(this.spill.length);
        for (let y = 0; y < ROWS; y++) {
            for (let x = 0; x < COLS; x++) {
                const i = y * COLS + x;
                next[i] = (0.945 * this.around(this.spill, x, y)) / 6 + 0.055 * this.glow[i];
            }
        }
        this.spill = next;
    }

    private fade(dt: number): void {
        this.leak = Math.min(0.2, this.leak + dt);
        while (this.leak >= 1 / 40) {
            this.leak -= 1 / 40;
            this.spread();
        }
        // Cells rise and fall slowly while the game runs quickly, so it drifts instead of blinking.
        const up = 1 - Math.exp(-dt * 5);
        const down = 1 - Math.exp(-dt * 1.2);
        for (let i = 0; i < this.glow.length; i++) {
            const goal = this.cells[i] ? 1 - Math.min(0.55, this.age[i] * 0.02) : 0;
            const g = this.glow[i] + (goal - this.glow[i]) * (goal > this.glow[i] ? up : down);
            this.glow[i] = g;
            this.pixels[i * 4] = g * 255;
            this.pixels[i * 4 + 1] = 255 * Math.exp(-this.age[i] * 0.07);
            this.pixels[i * 4 + 2] = Math.min(255, Math.sqrt(this.spill[i]) * 330);
            this.pixels[i * 4 + 3] = 255;
        }
        if (!this.graphics) return;
        const { gl, life } = this.graphics;
        gl.bindTexture(gl.TEXTURE_2D, life);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, COLS, ROWS, 0, gl.RGBA, gl.UNSIGNED_BYTE, this.pixels);
    }

    private liveWall(dt: number): void {
        // Moving the pointer starts new tiles under it.
        const at: [number, number] = this.want;
        const moved = Math.hypot(at[0] - this.bornAt[0], at[1] - this.bornAt[1]);
        if (this.near && moved > 0.7 && this.t - this.bornT > 0.7) {
            this.bornT = this.t;
            this.bornAt = at;
            const col = Math.round(at[0] / 0.225);
            const row = Math.round(-at[1] / 0.2598 - (col & 1 ? 0.5 : 0));
            this.colony(col + COLS / 2 - 1, row + ROWS / 2 - 1);
        }
        this.beat += dt * C.rate;
        if (this.beat >= 1) {
            this.beat -= 1;
            this.generation();
        }
        this.fade(dt);
    }

    /* ---- The ball ---- */

    /** What the ball should be doing for the screen that is showing. */
    private plan(): Plan {
        const { view, choice, match, team, teamSize, typed } = this.screen;
        const front = V.norm([-0.3, 0.12, 1]);
        const near = (c: Vec3) => [...this.panels].sort((a, b) => V.dot(b.c, c) - V.dot(a.c, c));
        const up: Plan["up"] = new Map();

        if (view === "signin" || view === "signup") {
            return { q: null, up, gather: Math.min(32, typed * 1.5) };
        }
        if (view === "home") {
            const p = this.faces[choice];
            up.set(p, [0.17, 0]);
            return { q: Q.between(p.c, front), up, gather: 32 };
        }
        if (view === "history") {
            const p = near(this.faces[2].c)[match % 32];
            up.set(p, [0.17, team]);
            return { q: Q.between(p.c, front), up, gather: 32 };
        }
        if (view === "join") {
            const c = this.faces[1].c;
            for (const p of near(c).slice(0, Math.min(19, typed))) up.set(p, [0.1, 0]);
            return { q: Q.between(c, front), up, gather: 32 };
        }

        // Creating a room: one lifted panel for each player, red on the left and blue on the right.
        const c = this.faces[0].c;
        const q = Q.between(c, front);
        const seen = near(c)
            .slice(0, 19)
            .map((p) => ({ p, v: Q.rot(q, p.c) }))
            .filter((o) => !o.p.five);
        for (const sign of [-1, 1]) {
            seen.filter((o) => (o.v[0] + 0.3) * sign > 0.18)
                .sort((a, b) => b.v[2] - a.v[2])
                .slice(0, teamSize)
                .forEach((o) => up.set(o.p, [0.15, sign < 0 ? 1 : 2]));
        }
        return { q, up, gather: 32 };
    }

    private step(dt: number, still = false): void {
        if (!still) this.t += dt;
        const t = this.t;
        const ease = (k: number) => 1 - Math.exp(-dt * k);
        const plan = this.plan();
        const view = this.screen.view;
        this.moveCamera(dt);

        const follow = ease(3.2);
        this.ptr = [
            this.ptr[0] + (this.want[0] - this.ptr[0]) * follow,
            this.ptr[1] + (this.want[1] - this.ptr[1]) * follow,
        ];
        this.mouse += ((this.near ? 1 : 0) - this.mouse) * ease(2.5);

        this.turn(dt, still, plan.q);
        const inverse: Quat = [-this.q[0], -this.q[1], -this.q[2], this.q[3]];

        // While teams are showing, the rest of the ball steps back so red and blue are easy to tell apart.
        const teams = view === "create" || view === "ready" || view === "history";
        const e = ease(3.4);
        this.byOrder.forEach((p, index) => {
            const goal = Math.max(0, Math.min(1, plan.gather - index));
            // A soft spring, so panels drift home rather than snap.
            p.gv += ((goal - p.g) * 5.5 - p.gv * 4.4) * dt;
            p.g += p.gv * dt;

            const up = plan.up.get(p);
            p.lift += ((up ? up[0] : 0) - p.lift) * e;
            p.lit += ((up ? 1 : 0) - p.lit) * e;

            let tint = teams ? V.mix(p.rest, C.calm, C.back) : p.rest;
            let line = V.mul(this.seam, teams ? 0.26 : 1);
            if (up && up[1] !== 0) {
                tint = up[1] === 1 ? C.red : C.blue;
                line = V.mul(tint, 1.5);
            } else if (up) {
                tint = V.mul(this.seam, 0.66);
                line = V.mix(this.seam, [0.95, 0.98, 1], 0.62);
            }
            p.tint = V.mix(p.tint, tint, e);
            p.line = V.mix(p.line, line, e);

            this.makeWay(p, inverse, dt);
        });
        this.keepApart(dt);
        this.keepInView();

        this.at[1] = BALL_AT[1] + Math.sin(t * 0.5) * 0.035;
        if (!still) this.liveWall(dt);
    }

    /** Turning: your drag first, then an unhurried return to the chosen panel. */
    private turn(dt: number, still: boolean, goal: Quat | null): void {
        const t = this.t;
        const free = performance.now() - this.dragged < 1400 && !still;
        const slow = Math.exp(-dt * (this.drag ? 9 : 1.5));
        this.spin = [this.spin[0] * slow, this.spin[1] * slow];
        if (Math.abs(this.spin[0]) + Math.abs(this.spin[1]) > 0.001) {
            const turned = Q.mul(Q.axis([0, 1, 0], this.spin[1] * dt), Q.axis([1, 0, 0], this.spin[0] * dt));
            this.q = Q.mul(turned, this.q);
        }
        if (!goal) {
            this.q = Q.mul(Q.axis(V.norm([0.12, 1, 0]), still ? 0 : dt * 0.11), this.q);
        } else if (!free) {
            const sway = Q.mul(
                Q.axis([0, 1, 0], Math.sin(t * 0.35) * 0.1),
                Q.axis([1, 0, 0], Math.sin(t * 0.27) * 0.05)
            );
            this.settle = Math.min(1, this.settle + dt * 0.7);
            const amount = 1 - Math.exp(-dt * (2.6 * this.settle + 0.15));
            this.q = Q.slerp(this.q, Q.mul(sway, goal), amount);
        }
    }

    /** Where a point is on screen, from the ball's centre, in wall units before the camera moves back. */
    private project(point: Vec3): [number, number] {
        const from = V.add(point, V.mul(EYE, -1));
        const depth = V.dot(from, FORWARD);
        return [(FOCUS * V.dot(from, RIGHT)) / depth, (FOCUS * V.dot(from, UP)) / depth];
    }

    /** Sits back just far enough to keep every floating panel in view, and eases in as the ball gathers. */
    private moveCamera(dt: number): void {
        let out = 1;
        for (const p of this.panels) {
            const loose = Math.max(0, 1 - p.g);
            const corner = p.five ? CORNER.five : CORNER.six;
            // The furthest a corner can stick out, at this panel's greatest tumble.
            const tip = Math.min(Math.PI / 2, (Math.abs(p.a0) + 0.5) * loose);
            const middle = Math.hypot(...V.add(p.c, this.resting(p))) + (0.07 + 0.04) * Math.min(1, loose);
            const edge = Math.hypot(middle + corner * Math.sin(tip), corner * Math.cos(tip) * Math.min(1, loose * 2));
            out = Math.max(out, edge);
        }
        // How close it may come depends on the window, but the whole ball always comes to 1.
        const apart = Math.max(0, Math.min(1, (out - 1.25) / 0.5));
        const goal = Math.min(1 - (1 - APART_MAX) * apart, this.roomy / reach(out));
        // Quick to move back, slow to come in.
        this.closeness = this.closeness === 0
            ? goal
            : this.closeness + (goal - this.closeness) * (1 - Math.exp(-dt * (goal < this.closeness ? 14 : 2.2)));
    }

    /** Loose panels make way for the pointer. Distances are in half-heights of the design. */
    private makeWay(p: Panel, inverse: Quat, dt: number): void {
        const at = this.project(V.add(Q.rot(this.q, V.add(p.c, this.offset(p))), this.at));
        const dx = (at[0] - this.ptr[0] / this.closeness) / HALF_HEIGHT;
        const dy = (at[1] - this.ptr[1] / this.closeness) / HALF_HEIGHT;
        const d = Math.hypot(dx, dy);
        const f = this.near && d < 0.5
            ? (1 - d / 0.5) * (1 - Math.min(1, p.g) * 0.82) * 2.6
            : 0;
        const force = Q.rot(inverse, [(dx / (d || 1)) * f, (dy / (d || 1)) * f, f * 0.3]);
        for (let k = 0; k < 3; k++) {
            p.pv[k] += (force[k] - p.push[k] * 3.2 - p.pv[k] * 2.8) * dt;
            p.push[k] += p.pv[k] * dt;
        }
    }

    /** Loose panels give way to each other. Panels in their place on the ball never move. */
    private keepApart(dt: number): void {
        const loose = this.panels.map((p) => Math.max(0, Math.min(1, 1 - p.g)));
        if (loose.every((l) => l < 0.001)) return;
        const spots = this.panels.map((p) => V.add(p.c, this.offset(p)));
        const room = this.panels.map((p, i) => {
            const seated = p.five ? ROOM.fiveSeated : ROOM.sixSeated;
            return seated + ((p.five ? ROOM.five : ROOM.six) - seated) * loose[i];
        });
        const firm = 1 - Math.exp(-dt * KEEP_APART);
        for (let i = 0; i < spots.length; i++) {
            for (let j = i + 1; j < spots.length; j++) {
                const both = loose[i] + loose[j];
                if (both < 0.001) continue;
                const gap = V.add(spots[j], V.mul(spots[i], -1));
                const l = Math.hypot(...gap) || 1e-6;
                const need = room[i] + room[j];
                if (l >= need) continue;
                // The looser panel moves further.
                const move = V.mul(gap, ((need - l) / l) * firm * Math.min(1, both));
                const a = V.mul(move, -loose[i] / both);
                const b = V.mul(move, loose[j] / both);
                this.panels[i].push = V.add(this.panels[i].push, a);
                this.panels[j].push = V.add(this.panels[j].push, b);
                spots[i] = V.add(spots[i], a);
                spots[j] = V.add(spots[j], b);
            }
        }
    }

    /** Stops the pointer pushing a loose panel out of the window. */
    private keepInView(): void {
        // The furthest out that still shows, solved from reach().
        const edge = ((this.roomy + (MARGIN * this.cssHeight * 0.8) / this.unit) / this.closeness) / FOCUS;
        const limit = (DISTANCE * edge) / Math.sqrt(1 + edge * edge);
        for (const p of this.panels) {
            const loose = Math.max(0, Math.min(1, 1 - p.g));
            if (loose < 0.05) continue;
            const spot = V.add(p.c, this.offset(p));
            const l = Math.hypot(...spot);
            const most = limit - (p.five ? CORNER.five : CORNER.six);
            if (l > most) p.push = V.add(p.push, V.mul(spot, (most - l) / l));
        }
    }

    /** How far a panel is from its place on the ball. */
    private offset(p: Panel): Vec3 {
        const drift = 0.07 * Math.sin(this.t * 0.33 + p.ph) * (1 - p.g);
        return V.add(V.add(this.resting(p), V.mul(p.c, drift)), p.push);
    }

    /** The same, without its drift or anything pushing it. */
    private resting(p: Panel): Vec3 {
        const loose = 1 - p.g;
        // It lines up over its place first, then drops in.
        const above = V.dot(p.home, p.c);
        const aside = V.add(p.home, V.mul(p.c, -above));
        const slide = loose * Math.pow(Math.abs(loose), LINE_UP - 1);
        return V.add(V.mul(aside, slide), V.mul(p.c, above * loose + p.lift));
    }

    private paint(): void {
        if (!this.graphics) return;
        const { gl, room, skin, dust } = this.graphics;
        const { width, height } = this.canvas;
        const [halfWidth, halfHeight] = this.page;

        // The camera follows the pointer a little.
        const sway = (from: number, across: number) => Math.max(-1, Math.min(1.5, from / across));
        const eye = V.add(EYE, [
            sway(this.ptr[0] - REST[0], 8) * 0.22,
            sway(this.ptr[1] - REST[1], HALF_HEIGHT) * 0.1,
            0,
        ]);
        const zn = 1;
        const zf = 30;
        const depth = (zf + zn) / (zf - zn);
        const near = (-2 * zf * zn) / (zf - zn);
        // Each row of the view turns a point in the ball's space into one part of its place on screen.
        const row = (a: Vec3, extra = 0) => [...a, extra - V.dot(a, eye)];
        const zoom = FOCUS * this.closeness;
        const rows = [
            row(V.add(V.mul(RIGHT, zoom / halfWidth), V.mul(FORWARD, this.centre[0] / halfWidth))),
            row(V.add(V.mul(UP, zoom / halfHeight), V.mul(FORWARD, this.centre[1] / halfHeight))),
            row(V.mul(FORWARD, depth), near),
            row(FORWARD),
        ];
        const view = [0, 1, 2, 3].flatMap((column) => rows.map((r) => r[column]));
        const toUv = (px: number) => (px / this.cssWidth) * 2;
        const words = toUv(this.wordsEnd) - 1;
        const attribute = (program: Program, name: string, size: number, stride: number, offset: number) => {
            const l = program.a(name);
            gl.enableVertexAttribArray(l);
            gl.vertexAttribPointer(l, size, gl.FLOAT, false, stride, offset);
            return l;
        };

        gl.viewport(0, 0, width, height);
        gl.clear(gl.DEPTH_BUFFER_BIT);
        gl.disable(gl.DEPTH_TEST);
        gl.disable(gl.BLEND);

        // The wall.
        gl.useProgram(room.p);
        gl.bindBuffer(gl.ARRAY_BUFFER, this.graphics.quad);
        const corner = attribute(room, "q", 2, 0, 0);
        gl.uniform2fv(room.u.home, this.centre);
        gl.uniform2fv(room.u.page, this.page);
        gl.uniform1f(room.u.side, this.side);
        gl.uniform1f(room.u.words, words);
        gl.uniform2f(room.u.soft, toUv(205), toUv(141));
        gl.uniform3f(room.u.mouse, this.ptr[0] + this.centre[0], this.ptr[1] + this.centre[1], this.mouse);
        gl.uniform1f(room.u.t, this.t);
        gl.bindTexture(gl.TEXTURE_2D, this.graphics.life);
        gl.uniform1i(room.u.life, 0);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        gl.disableVertexAttribArray(corner);

        // The ball.
        gl.useProgram(skin.p);
        gl.enable(gl.DEPTH_TEST);
        gl.bindBuffer(gl.ARRAY_BUFFER, this.graphics.panels);
        const parts = [
            attribute(skin, "pos", 3, 28, 0),
            attribute(skin, "nor", 3, 28, 12),
            attribute(skin, "edge", 1, 28, 24),
        ];
        gl.uniform1f(skin.u.gloss, C.gloss);
        gl.uniformMatrix4fv(skin.u.vp, false, view);
        gl.uniform4fv(skin.u.q2, this.q);
        gl.uniform3fv(skin.u.at, this.at);
        gl.uniform3fv(skin.u.eye, eye);
        gl.uniform2f(skin.u.res, width, height);
        gl.uniform1f(skin.u.side, this.side);
        gl.uniform2f(skin.u.words, words - toUv(20), words + toUv(30));
        const lamp = WALL_PER_WORLD * this.closeness;
        gl.uniform3f(skin.u.lamp, BALL_AT[0] + this.ptr[0] / lamp, 0.2 + this.ptr[1] / lamp, 2.1);
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
        for (const p of this.panels) {
            const loose = 1 - Math.min(1, p.g);
            const tumble = (p.a0 + Math.sin(this.t * 0.22 + p.ph) * 0.5) * loose;
            gl.uniform4fv(skin.u.q1, Q.axis(p.ax, tumble));
            gl.uniform3fv(skin.u.c, p.c);
            gl.uniform3fv(skin.u.off, this.offset(p));
            gl.uniform3fv(skin.u.tint, p.tint);
            gl.uniform1f(skin.u.lit, p.lit);
            gl.uniform3fv(skin.u.line, p.line);
            gl.drawArrays(gl.TRIANGLES, p.first, p.n);
        }
        for (const l of parts) gl.disableVertexAttribArray(l);

        // Dust, spread across the whole window in front of the wall.
        const wide = halfWidth / 8;
        const high = halfHeight / HALF_HEIGHT;
        const flat = [
            FOCUS / halfWidth, 0, 0, 0,
            0, FOCUS / halfHeight, 0, 0,
            0, 0, -depth, -1,
            0, 0, depth * EYE[2] + near, EYE[2],
        ];
        gl.useProgram(dust.p);
        gl.depthMask(false);
        gl.bindBuffer(gl.ARRAY_BUFFER, this.graphics.motes);
        gl.bufferSubData(gl.ARRAY_BUFFER, 0, new Float32Array(this.motes.flatMap(([x, y, z, h]) => [
            x * wide + Math.sin(this.t * 0.09 + h) * 0.5,
            y * high + Math.sin(this.t * 0.13 + h * 2) * 0.22,
            z,
        ])));
        const mote = attribute(dust, "pos", 3, 0, 0);
        gl.uniformMatrix4fv(dust.u.vp, false, flat);
        gl.uniform1f(dust.u.size, (18.2 * this.unit * (height / this.cssHeight)) / 160);
        gl.drawArrays(gl.POINTS, 0, this.motes.length);
        gl.disableVertexAttribArray(mote);
        gl.depthMask(true);
    }
}
