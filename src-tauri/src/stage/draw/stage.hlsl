// Compiled into *.cso beside this file, which is what Glint carries: `cargo test --bin glint -- --ignored shader_files` makes them anew.
// The self-test `stage` compiles this file on the PC and compares the pictures of both.

cbuffer Numbers : register(b0) {
    float2 origin;
    float2 start;
    float2 per;
    int along;
    float sigma;
    int4 within;
    int4 turn;
    int2 shift;
    float reach;
    float spare;
    float4 lay;
    float4 red;
    float4 green;
    float4 blue;
};

Texture2D<float4> sheet : register(t0);
SamplerState smooth : register(s0);

float4 whole(uint n : SV_VertexID) : SV_Position {
    return float4(n == 1 ? 3 : -1, n == 2 ? -3 : 1, 0, 1);
}

float3 pixel(int2 p) {
    p = clamp(p, within.xy, within.zw);
    return sheet.Load(int3(p.x * turn.x + p.y * turn.y + shift.x, p.x * turn.z + p.y * turn.w + shift.y, 0)).rgb;
}

// Every source pixel counts by how much of it the target's pixel covers. A target pixel smaller than a source pixel is taken
// as large as one, which is plain linear smoothing. At 1:1 it covers exactly one. In one pass, as OBS's area filter does it.
float4 pick(float4 at : SV_Position) : SV_Target {
    float2 middle = start + (at.xy - origin) * per;
    float2 half_wide = max(abs(per), 1.0) * 0.5;
    float2 from = middle - half_wide, to = middle + half_wide;
    float3 sum = 0;
    float all = 0;
    [loop] for (float y = floor(from.y); y < to.y; y += 1.0) {
        float high = min(to.y, y + 1.0) - max(from.y, y);
        [loop] for (float x = floor(from.x); x < to.x; x += 1.0) {
            float part = high * (min(to.x, x + 1.0) - max(from.x, x));
            sum += pixel(int2(int(x), int(y))) * part;
            all += part;
        }
    }
    float4 c = float4(sum / all, 1.0);
    return float4(dot(c, red), dot(c, green), dot(c, blue), 1.0);
}

float4 soft(float4 at : SV_Position) : SV_Target {
    int2 here = int2(at.xy);
    float wide = ceil(sigma * 3.0);
    float3 sum = 0;
    float all = 0;
    [loop] for (float i = -wide; i <= wide; i += 1.0) {
        float part = exp(-0.5 * i * i / (sigma * sigma));
        int2 p = along ? int2(here.x, here.y + int(i)) : int2(here.x + int(i), here.y);
        sum += pixel(p) * part;
        all += part;
    }
    return float4(sum / all, 1.0);
}

float4 laid(float4 at : SV_Position) : SV_Target {
    float2 d = at.xy - origin;
    float2 p = float2(dot(d, lay.xy), dot(d, lay.zw)) + start;
    float2 low = float2(within.xy), high = float2(within.zw) + 1.0;
    float2 size;
    sheet.GetDimensions(size.x, size.y);
    float3 c = sheet.SampleLevel(smooth, clamp(p, low + 0.5, high - 0.5) / size, 0).rgb;
    float beyond = max(max(low.x - p.x, p.x - high.x), max(low.y - p.y, p.y - high.y));
    return float4(beyond > reach ? float3(red.w, green.w, blue.w) : c, 1.0);
}
