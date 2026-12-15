#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <math.h>
#include <zlib.h>
#include "kseq.h"
KSEQ_INIT(gzFile, gzread)

int main(int argc, char *argv[])
{
	if (argc < 4) { fprintf(stderr, "usage: fqprep MIN_Q OUT.fastq IN1 [IN2 ...]\n"); return 1; }
	double min_q = atof(argv[1]);
	double thr = min_q > 0 ? pow(10.0, -min_q / 10.0) : -1.0;
	double lut[256];
	int i;
	for (i = 0; i < 256; ++i) lut[i] = pow(10.0, -(i - 33) / 10.0);
	FILE *out = fopen(argv[2], "w");
	if (!out) { fprintf(stderr, "cannot write %s\n", argv[2]); return 1; }
	long n_in = 0, n_out = 0;
	for (i = 3; i < argc; ++i) {
		gzFile fp = gzopen(argv[i], "r");
		if (!fp) { fprintf(stderr, "cannot read %s\n", argv[i]); return 1; }
		kseq_t *ks = kseq_init(fp);
		while (kseq_read(ks) >= 0) {
			++n_in;
			if (thr >= 0) {
				if (ks->qual.l == 0) continue;
				double s = 0;
				size_t j;
				for (j = 0; j < ks->qual.l; ++j) s += lut[(unsigned char)ks->qual.s[j]];
				if (ks->qual.l > 0 && s / ks->qual.l > thr) continue;
			}
			++n_out;
			fputc('@', out); fwrite(ks->name.s, 1, ks->name.l, out); fputc('\n', out);
			fwrite(ks->seq.s, 1, ks->seq.l, out); fputs("\n+\n", out);
			if (ks->qual.l) fwrite(ks->qual.s, 1, ks->qual.l, out);
			else { size_t j; for (j = 0; j < ks->seq.l; ++j) fputc('I', out); }
			fputc('\n', out);
		}
		kseq_destroy(ks);
		gzclose(fp);
	}
	fclose(out);
	printf("%ld\t%ld\n", n_in, n_out);
	return 0;
}
