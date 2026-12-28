// RGBA box filter with alpha-weighted colours. Caller sizes the linear memory.
typedef unsigned int u32;
typedef unsigned char byte;
static u32 hist[3][256];
static u32 nearest(u32 sum, u32 n) { return n ? (sum + n/2) / n : 0; }

void pixels(byte *src, int w, int h, byte *out, int ow, int oh, u32 *stats) {
  for(int c=0;c<3;c++) for(int i=0;i<256;i++) hist[c][i]=0;
  u32 count=0;
  for(int y=0;y<oh;y++) for(int x=0;x<ow;x++){
    int top=y*h/oh, bottom=(y+1)*h/oh, left=x*w/ow, right=(x+1)*w/ow;
    u32 a=0;
    unsigned long long sum[3]={0,0,0};
    for(int j=top;j<bottom;j++) for(int i=left;i<right;i++){
      byte *p=src+4*(j*w+i);
      if(!p[3]) continue;
      count++;
      a+=p[3];
      for(int c=0;c<3;c++){ sum[c]+=p[c]*p[3]; hist[c][p[c]]++; }
    }
    for(int c=0;c<3;c++) *out++=a?(sum[c]+a/2)/a:0;
    *out++=nearest(a,(right-left)*(bottom-top));
  }
  for(int c=0;c<3;c++){
    u32 n=0, k=0;
    while(k<255 && (n+=hist[c][k])<=(count? (count-1)/2 : 0)) k++;
    stats[c]=count?k:0;
  }
  stats[3]=count;
  // Return histograms for the same RMS calculation on both code paths.
  for(int c=0;c<3;c++) for(int i=0;i<256;i++) stats[4+c*256+i]=hist[c][i];
}
