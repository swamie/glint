// Compiled into pointer_*.cso beside this file, as stage/draw/stage.hlsl is into its own.
Texture2D<float4> under : register(t0);
Texture2D<float4> over : register(t1);
Texture2D<float4> flip : register(t2);
float4 pointer_whole(uint n : SV_VertexID) : SV_Position { return float4(n == 1 ? 3 : -1, n == 2 ? -3 : 1, 0, 1); }
uint3 bytes(float3 c) { return uint3(c * 255 + 0.5); }
float4 pointer_mix(float4 at : SV_Position) : SV_Target {
    int3 p = int3(at.xy, 0);
    float4 o = over.Load(p);
    uint3 c = bytes(lerp(under.Load(p).rgb, o.rgb, o.a)) ^ bytes(flip.Load(p).rgb);
    return float4(c / 255.0, 1);
}
