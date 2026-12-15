#include "kthread.h"
void kt_for(int n_threads, void (*func)(void*,long,int), void *data, long n)
{
	long i;
	for (i = 0; i < n; ++i) func(data, i, 0);
}
void kt_pipeline(int n_threads, void *(*func)(void*, int, void*), void *shared_data, int n_steps)
{
	for (;;) {
		int s;
		void *d = func(shared_data, 0, 0);
		if (d == 0) break;
		for (s = 1; s < n_steps && d; ++s) d = func(shared_data, s, d);
	}
}
