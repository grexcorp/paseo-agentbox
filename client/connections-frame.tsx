import { useEffect, useRef, useState } from "react";
import { View } from "react-native";
import { HtmlFrame, type HtmlFrameHandle } from "@getpaseo/plugin/client/ui";
import type { Curve } from "./connections-place";

/*
 * The curves of the Connections page, the one place the plugin draws with SVG and uses Paseo's `HtmlFrame` (the
 * exception of L12, docs/invariants/connections.md). The frame is a picture and nothing else: transparent, behind the
 * cards, never pressed, never read out, with no address it may reach (`csp` is not given). It is handed only numbers
 * and colours (`FramePicture`), so no name of a project or a service gets into its text. Without it the page says the
 * same: every curve ends at a row that says what it is.
 */

/** What the frame draws: the curves, and the stroke and arrow it draws them with. */
export interface FramePicture {
  curves: readonly Curve[];
}

/** The page in the frame: it draws each picture it is sent, whole, so a change of theme or width needs no new page. */
export const FRAME_PAGE = `<style>
html,body{margin:0;height:100%;overflow:hidden;background:transparent}
svg{display:block;width:100%;height:100%}
</style><svg id="s" aria-hidden="true" focusable="false"></svg><script>
const NS="http://www.w3.org/2000/svg",svg=document.getElementById("s");
const add=(tag,set)=>{const e=document.createElementNS(NS,tag);for(const k in set)e.setAttribute(k,set[k]);svg.append(e)};
addEventListener("message",({data})=>{
  if(!data||!Array.isArray(data.curves))return;
  svg.replaceChildren();
  for(const {from,to,bend,color,arrow} of data.curves){
    const d=Math.sign(to.x-from.x)||1,a=arrow==="from"?9*d:0,b=arrow==="to"?-9*d:0;
    add("path",{d:"M"+(from.x+a)+","+from.y+" C"+(from.x+d*bend)+","+from.y+" "+(to.x-d*bend)+","+to.y+" "+(to.x+b)+","+to.y,
      fill:"none",stroke:color,"stroke-width":2.25});
    if(arrow===null)add("circle",{cx:to.x,cy:to.y,r:4,fill:color});
    else{
      const e=arrow==="to"?to:from,s=arrow==="to"?-d:d;
      add("path",{d:"M"+e.x+","+e.y+" l"+(s*10)+",-5.5 v11 z",fill:color});
    }
  }
});
</script>`;

export function CurvesFrame({ curves }: FramePicture) {
  const frame = useRef<HtmlFrameHandle>(null);
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading");
  useEffect(() => {
    if (state === "ready") frame.current?.postMessage({ curves });
  }, [state, curves]);
  if (state === "failed") return null;
  return (
    <View
      aria-hidden
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{ position: "absolute", top: 0, right: 0, bottom: 0, left: 0, pointerEvents: "none" }}
    >
      <HtmlFrame
        ref={frame}
        html={FRAME_PAGE}
        fill
        scrollEnabled={false}
        onLoad={() => setState("ready")}
        onError={({ type }) => (type === "load" || type === "script" ? setState("failed") : undefined)}
      />
    </View>
  );
}
