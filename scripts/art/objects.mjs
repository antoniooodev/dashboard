// The objects of the interface: one for each area, and four larger pictures.
// Material 1 is plaster, 2 is ink, 4 is the yellow that marks a decision.
export const areas = {
  week: `vec2 r=vec2(box(p-vec3(0,.09,0),vec3(1.12,.09,.5),.07),1.);
    for(int i=0;i<5;i++){float f=float(i);float h=i==0?.34:i==1?.5:i==2?.78:i==3?.42:.28;
      r=U(r,vec2(box(p-vec3(-.84+f*.42,.2+h,0),vec3(.165,h,.34),.08),i==2?2.:1.));}return r;`,
  tasks: `vec3 q=p-vec3(0,.86,0);q.yz=rot(.12)*q.yz;
    float t=box(q,vec3(.86,.86,.24),.2);float g=box(q-vec3(0,0,.3),vec3(.66,.66,.16),.14);t=smax(t,-g,.05);
    float k=min(cap(q,vec3(-.36,-.02,.26),vec3(-.08,-.3,.26),.105),cap(q,vec3(-.08,-.3,.26),vec3(.46,.4,.26),.105));
    return U(vec2(t,1.),vec2(k,2.));`,
  projects: `vec2 r=vec2(length(p-vec3(-.5,1.42,0))-.44,2.);
    r=U(r,vec2(box(p-vec3(.5,1.4,0),vec3(.42,.42,.36),.13),1.));
    vec3 q=p-vec3(-.5,.46,0);float d=max(length(q.xy-vec2(.42,.42))-.88,max(abs(q.x)-.44,abs(q.y)-.44));
    r=U(r,vec2(ext(d,q.z,.36,.05),1.));q=p-vec3(.5,.46,0);
    r=U(r,vec2(ext(rect(q.xy,vec2(.44,.44),vec4(.04,.4,.4,.04)),q.z,.36,.05),1.));return r;`,
  calendar: `vec3 q=p-vec3(0,.9,0);q.yz=rot(.2)*q.yz;
    vec2 r=vec2(box(q,vec3(.92,.82,.2),.13),1.);
    r=U(r,vec2(box(q-vec3(0,.6,.03),vec3(.93,.25,.21),.12),2.));
    for(int i=0;i<2;i++){float x=i==0?-.45:.45;vec3 k=q-vec3(x,.86,.03);r=U(r,vec2(tor(k.zyx,.2,.055),1.));}
    vec3 k=q-vec3(.0,-.24,.2);k.xy-=clamp(floor(k.xy/.4+.5),vec2(-1.,-.5),vec2(1.,.5))*.4;
    vec3 a=q-vec3(-.42,-.02,.2);for(int i=0;i<6;i++){vec3 c=a-vec3(float(i%3)*.42,-float(i/3)*.42,0);r=U(r,vec2(box(c,vec3(.12,.12,.04),.035),i==4?2.:1.));}return r;`,
  documents: `vec3 q=p-vec3(0,.78,0);q.yz=rot(.16)*q.yz;
    vec2 r=vec2(ext(min(rect(q.xy-vec2(0,-.02),vec2(1.,.72),vec4(.14,.14,.14,.14)),rect(q.xy-vec2(-.52,.66),vec2(.46,.22),vec4(.14,.02,.14,.02))),q.z+.24,.06,.04),2.);
    vec3 s=q-vec3(.06,.22,-.06);s.xy=rot(.05)*s.xy;r=U(r,vec2(box(s,vec3(.8,.78,.035),.03),1.));
    s=q-vec3(-.04,.1,.06);s.xy=rot(-.04)*s.xy;r=U(r,vec2(box(s,vec3(.82,.78,.035),.03),1.));
    s=q-vec3(0,-.16,.22);s.yz=rot(.12)*s.yz;r=U(r,vec2(ext(rect(s.xy,vec2(1.,.58),vec4(.14,.14,.14,.14)),s.z,.07,.05),1.));return r;`,
  expenses: `vec2 r=vec2(1e3,1.);for(int i=0;i<4;i++){float f=float(i);vec3 q=p-vec3(-.34+.05*sin(f*2.3),.14+f*.27,-.12+.05*cos(f*3.1));
      float d=cyl(q,.72,.125,.05);d=smax(d,-cyl(q-vec3(0,.13,0),.55,.03,.02),.03);r=U(r,vec2(d,i==3?2.:1.));}
    vec3 q=p-vec3(.74,.62,.42);q.xy=rot(.22)*q.xy;q.xz=rot(.5)*q.xz;float d=cylz(q,.6,.1,.045);d=smax(d,-cylz(q-vec3(0,0,.11),.45,.03,.02),.03);
    return U(r,vec2(d,1.));`,
  warehouse: `vec3 k=vec3(abs(p.x)-.9,p.y-.94,abs(p.z)-.38);vec2 r=vec2(box(k,vec3(.065,.94,.065),.03),1.);for(int i=0;i<3;i++)r=U(r,vec2(box(p-vec3(0,.14+float(i)*.64,0),vec3(.96,.055,.45),.03),1.));r=U(r,vec2(box(p-vec3(-.36,.48,.02),vec3(.42,.26,.34),.05),1.));r=U(r,vec2(box(p-vec3(.3,1.1,.03),vec3(.46,.25,.35),.05),2.));r=U(r,vec2(box(p-vec3(-.48,1.03,.02),vec3(.22,.18,.32),.05),1.));return U(r,vec2(box(p-vec3(-.22,1.7,.02),vec3(.5,.22,.34),.05),1.));`,
  numbers: `vec2 r=vec2(box(p-vec3(0,.07,0),vec3(1.06,.07,.52),.05),1.);
    r=U(r,vec2(cyl(p-vec3(-.66,.44,0),.27,.32,.07),1.));r=U(r,vec2(cyl(p-vec3(0,.68,0),.27,.56,.07),1.));
    return U(r,vec2(cyl(p-vec3(.66,.98,0),.27,.86,.07),2.));`,
  messages: `vec3 q=p-vec3(0,1.04,0);float d=rect(q.xy,vec2(1.,.68),vec4(.5,.5,.5,.5));
    vec2 k=q.xy-vec2(-.5,-.68);float tl=max(max(-k.x-.18,k.y-.2),dot(k-vec2(.32,.0),normalize(vec2(.75,-.75))));tl=max(tl,-k.y-.34);
    d=smin(d,tl,.1);vec2 r=vec2(ext(d,q.z,.27,.12),1.);
    for(int i=0;i<3;i++)r=U(r,vec2(length(q-vec3(-.46+float(i)*.46,0,.24))-.15,2.));return r;`,
  chats: `vec3 q=p-vec3(-.22,1.12,-.16);float d=ext(length(q.xy*vec2(.92,1.))-.66,q.z,.2,.12);
    vec3 k=q-vec3(-.42,-.5,0);d=smin(d,cap(k,vec3(0,0,0),vec3(-.16,-.26,0),.1),.14);vec2 r=vec2(d*.92,2.);
    q=p-vec3(.36,.66,.3);d=ext(length(q.xy*vec2(.92,1.))-.52,q.z,.18,.11);
    k=q-vec3(.32,-.38,0);d=smin(d,cap(k,vec3(0,0,0),vec3(.14,-.2,0),.08),.12);r=U(r,vec2(d*.92,1.));
    for(int i=0;i<3;i++)r=U(r,vec2(length(q-vec3(-.24+float(i)*.24,0,.18))-.075,2.));return r;`,
  people: `vec2 r=vec2(1e3,1.);for(int i=0;i<3;i++){float x=i==0?0.:i==1?-.74:.74;float k=i==0?1.:.74;vec3 q=(p-vec3(x,0,i==0?.3:-.34))/k;
      r=U(r,vec2((length(q-vec3(0,1.3,0))-.34)*k,i==0?2.:1.));q-=vec3(0,.02,0);q.z*=1.2;float d=length(q*vec3(1.,.86,1.))-.68;d=smax(d,-q.y,.08);
      r=U(r,vec2(d*.76*k,i==0?1.:2.));}return r;`,
  meetings: `vec3 q=p-vec3(-.2,.72,0);vec2 r=vec2(box(q,vec3(.82,.58,.42),.2),1.);
    r=U(r,vec2(cylz(q-vec3(-.12,0,.44),.36,.1,.05),2.));r=U(r,vec2(cylz(q-vec3(-.12,0,.5),.2,.07,.04),1.));
    vec3 k=q-vec3(1.06,0,0);float w=.2+.34*smoothstep(-.2,.32,k.x);float d=max(abs(k.x)-.26,abs(k.y)-w);r=U(r,vec2(ext(d+.05,k.z,.3,.05)-.05,1.));
    return U(r,vec2(length(q-vec3(.52,.34,.4))-.075,2.));`,
  vault: `vec3 q=p-vec3(0,.94,0);float d=box(q,vec3(.88,.82,.62),.18);d=smax(d,-box(q-vec3(0,0,.66),vec3(.68,.62,.1),.1),.04);
    vec2 r=vec2(d,1.);r=U(r,vec2(box(q-vec3(0,0,.56),vec3(.62,.56,.08),.08),1.));vec3 w=q-vec3(0,0,.72);
    r=U(r,vec2(tor(w,.28,.055),2.));r=U(r,vec2(cylz(w,.1,.1,.04),2.));
    for(int i=0;i<3;i++){vec3 k=w;k.xy=rot(float(i)*PI/3.+.3)*k.xy;r=U(r,vec2(cap(k,vec3(-.28,0,0),vec3(.28,0,0),.035),2.));}
    r=U(r,vec2(min(cyl(p-vec3(-.58,.07,0),.14,.07,.03),cyl(p-vec3(.58,.07,0),.14,.07,.03)),2.));return r;`,
  bell: `vec3 q=p-vec3(0,.16,0);q.xy=rot(.14)*q.xy;q.yz=rot(.08)*q.yz;float l=length(q.xz);
    float w=.4+.44*pow(clamp((1.2-q.y)/1.05,0.,1.),2.);float d=smax(l-w,abs(q.y-.68)-.54,.12)*.62;
    d=smin(d,(length((q-vec3(0,1.08,0))*vec3(1.,1.05,1.))-.4)*.9,.16);vec2 r=vec2(d,1.);
    r=U(r,vec2(length(vec2(l-.84,q.y-.16))-.085,1.));r=U(r,vec2(length(q-vec3(0,1.6,0))-.14,2.));
    return U(r,vec2(length(q-vec3(0,.02,0))-.24,2.));`,
  search: `vec3 q=p-vec3(-.12,1.1,0);q.yz=rot(.1)*q.yz;vec2 r=vec2(tor(q,.56,.15),1.);
    r=U(r,vec2(cylz(q,.5,.03,.02),3.));
    return U(r,vec2(cap(q,vec3(.52,-.52,0),vec3(.94,-.94,0),.17),2.));`,
  settings: `vec3 q=p-vec3(0,.95,0);q.yz=rot(.12)*q.yz;float l=length(q.xy);float s=PI/4.;float a=mod(atan(q.x,q.y)+s*.5,s)-s*.5;
    float d=smin(l-.68,rect(l*vec2(sin(a),cos(a))-vec2(0,.74),vec2(.17,.2),vec4(.07)),.07);d=smax(d,-(l-.34),.05);
    vec2 r=vec2(ext(d,q.z,.26,.1)*.85,1.);return U(r,vec2(length(q)-.25,2.));`,
  administration: `vec3 q=p-vec3(0,.8,0);q.yz=rot(.14)*q.yz;vec2 r=vec2(box(q,vec3(.96,.78,.18),.17),1.);
    for(int i=0;i<3;i++){float y=.42-float(i)*.42;float d=cap(q,vec3(-.64,y,.18),vec3(.64,y,.18),.06);r.x=smax(r.x,-d,.03);
      float x=i==0?.34:i==1?-.3:.12;r=U(r,vec2(cylz(q-vec3(x,y,.2),.17,.12,.05),i==1?2.:1.));}return r;`,
  platform: `vec2 r=vec2(1e3,1.);for(int i=0;i<3;i++){float f=float(i);vec3 q=p-vec3(0,.22+f*.56,0);
      float d=box(q,vec3(.92-f*.0,.13,.92),.11);r=U(r,vec2(d,i==2?2.:1.));}
    vec3 q=p;q.xz=abs(q.xz)-.68;return U(r,vec2(cyl(q-vec3(0,.7,0),.07,.6,.02),1.));`,
  profile: `vec2 r=vec2(length(p-vec3(0,1.42,0))-.42,2.);vec3 q=p-vec3(0,.02,0);q.z*=1.25;
    float d=length(q)-.92;d=smax(d,-p.y,.08);return U(r,vec2(d*.8,1.));`,
};

/** The items of the vault that no other picture covers. */
export const items = {
  card: `vec3 q=p-vec3(0,.82,0);q.xy=rot(.12)*q.xy;q.yz=rot(.2)*q.yz;vec2 r=vec2(box(q,vec3(1.08,.7,.075),.07),2.);r=U(r,vec2(box(q-vec3(0,.33,.02),vec3(1.082,.13,.066),.02),1.));r=U(r,vec2(box(q-vec3(-.66,-.16,.075),vec3(.2,.15,.03),.03),1.));for(int i=0;i<3;i++)r=U(r,vec2(length((q-vec3(.3+float(i)*.24,-.42,.08))*vec3(1.,1.,1.6))-.07,1.));
    return r;`,
  person: areas.profile,
  bank: `vec2 r=vec2(box(p-vec3(0,.08,0),vec3(1.08,.08,.62),.04),1.);r=U(r,vec2(box(p-vec3(0,.22,0),vec3(.96,.07,.52),.04),1.));for(int i=0;i<4;i++)r=U(r,vec2(cyl(p-vec3(-.72+float(i)*.48,.68,.16),.13,.42,.04),1.));r=U(r,vec2(box(p-vec3(0,.68,-.2),vec3(.8,.42,.2),.03),2.));r=U(r,vec2(box(p-vec3(0,1.14,0),vec3(1.0,.07,.56),.04),1.));
    vec3 q=p-vec3(0,1.2,0);r=U(r,vec2(ext(roof(q.xy,1.04,.56),q.z,.54,.05),2.));return r;`,
};

/** `width` is the size of the published picture; `w` and `h` that of the rendering. */
export const scenes = {
  mark: {
    map: `vec2 k=p.xy-vec2(.24,2.16);
    float d=min(length(vec2(k.x+1.24,k.y-clamp(k.y,-1.56,0.))),length(vec2(k.x-clamp(k.x,0.,.76),k.y-1.24)));
    if(k.x<0.&&k.y>0.)d=min(d,abs(length(k)-1.24));
    vec2 r=vec2(ext(d-.6,p.z,.6,.16),1.);
    return U(r,vec2(length(p-vec3(.76,1.64,0))-.76,4.));`,
    zoom: 2.75,
    cy: 1.95,
    w: 1200,
    h: 1200,
    yaw: 0.5,
    pitch: 0.26,
    width: 1200,
  },
  binder: {
    map: `vec3 q=p-vec3(0,1.12,0);vec2 r=vec2(1e3,1.);float s=box(q-vec3(-.06,0,0),vec3(.9,1.1,.52),.08);s=smax(s,-box(q-vec3(.2,.1,0),vec3(1.,1.2,.4),.04),.02);r=vec2(s,2.);
    r=U(r,vec2(box(q-vec3(.02,-.02,0),vec3(.86,1.,.37),.02),1.));vec3 h=q-vec3(-.94,-.45,0);r.x=smax(r.x,-cylx(h,.17,.3,.02),.03);return r;`,
    zoom: 1.75,
    cy: 1.05,
    w: 720,
    h: 720,
    yaw: -0.6,
    width: 720,
  },
  calm: {
    map: `vec3 q=p-vec3(0,.36,0);float d=length(q*vec3(.8,2.4,.95))/2.4*1.-.36;d=(length(q/vec3(1.15,.36,.95))-1.)*.34;vec2 r=vec2(d,1.);
    q=p-vec3(.08,1.,0);q.xy=rot(.05)*q.xy;r=U(r,vec2((length(q/vec3(.82,.3,.7))-1.)*.28,1.));q=p-vec3(-.03,1.52,0);r=U(r,vec2((length(q/vec3(.52,.24,.46))-1.)*.22,2.));
    return U(r,vec2(length(p-vec3(0,2.05,0))-.3,1.));`,
    zoom: 1.75,
    cy: 1.12,
    w: 720,
    h: 720,
    pitch: 0.24,
    width: 720,
  },
  ball: {
    map: `return vec2(length(p-vec3(0,.8,0))-.8,4.);`,
    zoom: 1.25,
    cy: 0.78,
    w: 320,
    h: 320,
    width: 120,
  },
};

/** Areas that say something about the day take the color of what they say. */
export const signals = {
  messages: ["red"],
  meetings: ["green"],
  tasks: ["red", "orange", "green"],
  calendar: ["orange", "green"],
  documents: ["red", "orange"],
  expenses: ["red", "orange"],
  warehouse: ["red", "orange", "green"],
  vault: ["green"],
  bell: ["red"],
  settings: ["green"],
};

const folder = (sheets) => `vec3 q=p-vec3(0,.8,0);q.yz=rot(.1)*q.yz;
    vec2 r=vec2(ext(smin(rect(q.xy-vec2(0,-.04),vec2(1.02,.72),vec4(.13)),rect(q.xy-vec2(-.56,.66),vec2(.42,.2),vec4(.12,.02,.12,.02)),.12),q.z+.17,.07,.045),3.);
    ${sheets ? "vec3 s=q-vec3(.04,.14,-.02);s.xy=rot(.03)*s.xy;r=U(r,vec2(box(s,vec3(.86,.74,.03),.025),1.));" : ""}
    vec3 f=q-vec3(0,-.14,.13);f.yz=rot(.1)*f.yz;return U(r,vec2(ext(rect(f.xy,vec2(1.02,.62),vec4(.13)),f.z,.075,.05),3.));`;

/** Folders of the desk, seen almost from the front. They take the color of their project. */
export const desk = { folder: folder(false), "folder-full": folder(true) };
