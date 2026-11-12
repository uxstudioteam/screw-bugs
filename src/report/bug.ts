/*
 * screw-bugs' animated idle bug, the brand mark in both pages' top bar. Two 60 × 60 GIFs from the
 * design handover (idle-dark: a lime bug for the dark theme; idle-light: a dark bug for the light
 * theme; the "long" idle), 4 frames (4000 / 150 / 450 / 150 ms: the bug rests, then moves) of a
 * bug on a 15 × 15 cell grid, 4 px per cell, on a transparent background. Embedded as base64
 * (generated once with `base64 -w0 idle-*-long.gif`), so
 * each page stays one file that loads no image; the CSP allows `data:` images.
 */

/** The bug's color in each GIF, sampled from its palette. */
export const BUG_LIME = '#96F011';
export const BUG_DARK = '#1D1D1D';

/** idle-dark: the lime bug, for the dark theme. */
export const BUG_GIF_ON_DARK =
  'data:image/gif;base64,R0lGODlhPAA8AIEAAAAAAJbwEQAAAAAAACH/C05FVFNDQVBFMi4wAwEAAAAh+QQJkAEAACwAAAAAPAA8AAAI3AABCBxIsKDBgwgTKlzIsKHDhxAjSpxIsaLFixgzatzIsaPHjwQDiBxJsmRJkAhNqlSJ8uDKlyNbGoQJU2ZBmi9thsTJUqdAnj19AjVpcyhPkEZxIk1a8yPTph5X+nQodSrDqlYVYs2aMihXl16/3gwrduDWsmafnt2odq3GtmTfwj15cW5biHbV4s3LdC9fo37/Ag0sWOnDwkMJI85Z9+9Svo/zRrY7eW5luJfvOnW8GepYop0Zz4yb0fBo0FFpdkXd0fRnuqk972TN0fVs2K1Vg6WNtrfv38AXBgQAIfkECQ8AAAAsCAAMACwALACBAAAAlvARAAAAAAAACKAAAQgcSFBggIMIEypUWLChw4YLI0Z8SNGhxIsIK2ociBHjxo0dL37UGFLiyIolJ558mHLhSoItS66MGXImTY8nb+IcafKlz54+bboMKpQh0Zwqj34EqpRk0qYon0JlqZMpyKpSnWI1ynMr14Jew4odS7as2bNo06pduxMs2aJh4XqVu5UuVrtV8erUe5NvAKpDu7aFmTXqYI6FKda0mDggACH5BAktAAAALAgACAAsADAAgQAAAJbwEQAAAAAAAAixAAEIHEhQYICDCBMqVFiwocOGCyNGfEjRocSLCCtqHIgR48aNHS9+1BhS4siKJSeefJhy4UqCLUuujBlyJk2PJ2/iHGnypc+ePm26DCqUIdGcKo9+BKqUZNKmKJ9CZamTKciqUp1iNcpzK9eCXsOKHUu2rNmzaNOqXbsTLNmiYeF6lbuVLla7VfHq1HuTbwCqQ7u2hZk16mCOhSnWtJgYsEjGgZd2dJzQL+WMSA8bTBwQACH5BAkPAAAALAgACAAsADAAgQAAAJbwEQAAAAAAAAiwAAEIHEhQYICDCBMqVFiwocOGCyNGfEjRocSLCCtqHIgR48aNHS9+1BhS4siKJSeefJhy4UqCLUuujBlyJk2PJ2/iHKlTZM6eKnkCdflzaEKbRF++NKl0adCmQpNC/WiUYdGqAZBi1VqVJdavYMOKHUu2rNmzaIF6/crVaNuhb9Ve7TrXbV24d+VG9QnxKciOa63uZdpX6t+dBQlTBWzRL0nGhQUvRgzTMUrIiS0DCAgAOw==';

/** idle-light: the dark bug, for the light theme. */
export const BUG_GIF_ON_LIGHT =
  'data:image/gif;base64,R0lGODlhPAA8AIEAAAAAAB0dHQAAAAAAACH/C05FVFNDQVBFMi4wAwEAAAAh+QQJkAEAACwAAAAAPAA8AAAI3AABCBxIsKDBgwgTKlzIsKHDhxAjSpxIsaLFixgzatzIsaPHjwQDiBxJsmRJkAhNqlSJ8uDKlyNbGoQJU2ZBmi9thsTJUqdAnj19AjVpcyhPkEZxIk1a8yPTph5X+nQodSrDqlYVYs2aMihXl16/3gwrduDWsmafnt2odq3GtmTfwj15cW5biHbV4s3LdC9fo37/Ag0sWOnDwkMJI85Z9+9Svo/zRrY7eW5luJfvOnW8GepYop0Zz4yb0fBo0FFpdkXd0fRnuqk972TN0fVs2K1Vg6WNtrfv38AXBgQAIfkECQ8AAAAsCAAMACwALACBAAAAHR0dAAAAAAAACKAAAQgcSFBggIMIEypUWLChw4YLI0Z8SNGhxIsIK2ociBHjxo0dL37UGFLiyIolJ558mHLhSoItS66MGXImTY8nb+IcafKlz54+bboMKpQh0Zwqj34EqpRk0qYon0JlqZMpyKpSnWI1ynMr14Jew4odS7as2bNo06pduxMs2aJh4XqVu5UuVrtV8erUe5NvAKpDu7aFmTXqYI6FKda0mDggACH5BAktAAAALAgACAAsADAAgQAAAB0dHQAAAAAAAAixAAEIHEhQYICDCBMqVFiwocOGCyNGfEjRocSLCCtqHIgR48aNHS9+1BhS4siKJSeefJhy4UqCLUuujBlyJk2PJ2/iHGnypc+ePm26DCqUIdGcKo9+BKqUZNKmKJ9CZamTKciqUp1iNcpzK9eCXsOKHUu2rNmzaNOqXbsTLNmiYeF6lbuVLla7VfHq1HuTbwCqQ7u2hZk16mCOhSnWtJgYsEjGgZd2dJzQL+WMSA8bTBwQACH5BAkPAAAALAgACAAsADAAgQAAAB0dHQAAAAAAAAiwAAEIHEhQYICDCBMqVFiwocOGCyNGfEjRocSLCCtqHIgR48aNHS9+1BhS4siKJSeefJhy4UqCLUuujBlyJk2PJ2/iHKlTZM6eKnkCdflzaEKbRF++NKl0adCmQpNC/WiUYdGqAZBi1VqVJdavYMOKHUu2rNmzaIF6/crVaNuhb9Ve7TrXbV24d+VG9QnxKciOa63uZdpX6t+dBQlTBWzRL0nGhQUvRgzTMUrIiS0DCAgAOw==';

/** The GIFs' first frame, the bug at rest, on the same 15 × 15 grid. */
export const BUG_REST_PATH =
  'M5 2h5v2H5zM4 4h7v1H4zM4 5h2v2H4zM4 7h7v5H4zM2 8h11v2H2zM4 12h3v2H4zM9 12h2v2H9z';

/** That still frame in one color, as an SVG `data:` URL, for readers who prefer less motion. */
export const bugStill = (color: string): string =>
  `data:image/svg+xml,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 15 15" shape-rendering="crispEdges">` +
      `<path fill="${color}" d="${BUG_REST_PATH}"/></svg>`,
  )}`;
