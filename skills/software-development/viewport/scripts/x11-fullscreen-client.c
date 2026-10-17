// SPDX-License-Identifier: MIT
// A window that asks for fullscreen in the shapes a real X11 game uses,
// for testing the fullscreen chain (xwm -> view.focus -> shell covering)
// against a throwaway nested Viewport instance.
//
//   x11-fullscreen-client pre    _NET_WM_STATE=FULLSCREEN set before mapping
//                                (read at map/manage time)
//   x11-fullscreen-client post   mapped first, then a ClientMessage
//                                _NET_WM_STATE ADD sent to the root
//   x11-fullscreen-client plain  no request at all (control)
//
// Compile inside the repo devshell (cc/pkg-config/libX11 live there, not on
// the host PATH):
//   nix develop -c bash -c "cc -O0 x11-fullscreen-client.c -o /tmp/fsclient $(pkg-config --cflags --libs x11)"
//
// Run against a nested instance with DISPLAY=:N, N from its
// "Xwayland ready on :N" log line. Prints `mapped 0xID` once up and painted,
// then serves events until killed.
//
// Verify the grant from outside, BOTH checks:
//   xprop -id ID _NET_WM_STATE    -> must gain _NET_WM_STATE_FULLSCREEN
//   xwininfo -id ID               -> must show the output size at 0,0 once
//                                    the shell's covering rect is applied
#include <X11/Xatom.h>
#include <X11/Xlib.h>
#include <X11/Xutil.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

int main(int argc, char **argv) {
    const char *mode = argc > 1 ? argv[1] : "pre";

    Display *d = XOpenDisplay(NULL);
    if (!d) {
        fprintf(stderr, "no X display - is Xwayland running?\n");
        return 2;
    }
    int screen = DefaultScreen(d);
    Window root = RootWindow(d, screen);
    Window win = XCreateSimpleWindow(d, root, 0, 0, 512, 288, 0, BlackPixel(d, screen),
                                     WhitePixel(d, screen));

    // WM_CLASS shaped like a Steam game; change if another shape is needed.
    XStoreName(d, win, "FINAL FANTASY XVI");
    XClassHint class_hint = {.res_name = "ffxvi.exe", .res_class = "steam_app_2515020"};
    XSetClassHint(d, win, &class_hint);
    XSelectInput(d, win, StructureNotifyMask | ExposureMask);

    Atom net_type = XInternAtom(d, "_NET_WM_WINDOW_TYPE", False);
    Atom net_normal = XInternAtom(d, "_NET_WM_WINDOW_TYPE_NORMAL", False);
    XChangeProperty(d, win, net_type, XA_ATOM, 32, PropModeReplace,
                    (unsigned char *)&net_normal, 1);

    Atom net_state = XInternAtom(d, "_NET_WM_STATE", False);
    Atom fullscreen = XInternAtom(d, "_NET_WM_STATE_FULLSCREEN", False);

    if (strcmp(mode, "pre") == 0) {
        // State on the window before it maps: what a manager reads at
        // MapRequest time.
        XChangeProperty(d, win, net_state, XA_ATOM, 32, PropModeReplace,
                        (unsigned char *)&fullscreen, 1);
    }

    XMapWindow(d, win);
    XFlush(d);

    int asked = 0;
    for (;;) {
        XEvent event;
        XNextEvent(d, &event);
        if (event.type == MapNotify) {
            GC gc = XCreateGC(d, win, 0, NULL);
            XSetForeground(d, gc, WhitePixel(d, screen));
            XFillRectangle(d, win, gc, 0, 0, 512, 288);
            XFreeGC(d, gc);
            XFlush(d);
            printf("mapped 0x%lx\n", (unsigned long)win);
            fflush(stdout);

            if (strcmp(mode, "post") == 0 && !asked) {
                asked = 1;
                // A runtime request, the way a client asks a manager.
                XEvent e;
                memset(&e, 0, sizeof(e));
                e.xclient.type = ClientMessage;
                e.xclient.window = win;
                e.xclient.message_type = net_state;
                e.xclient.format = 32;
                e.xclient.data.l[0] = 1; // _NET_WM_STATE_ADD
                e.xclient.data.l[1] = (long)fullscreen;
                e.xclient.data.l[2] = 0;
                e.xclient.data.l[3] = 1; // normal application
                e.xclient.data.l[4] = 0;
                XSendEvent(d, root, False,
                           SubstructureRedirectMask | SubstructureNotifyMask, &e);
                XFlush(d);
            }
        }
    }
    return 0;
}
