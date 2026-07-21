function(conn) {
  // id 2 = 00012006 Requested Metrics (read + notify; little-endian UUID arrays).
  appConn.regUuid(conn, 2,
    [6, 12, 59, 171, 168, 167, 3, 152, 129, 77, 137, 133, 3, 0, 1, 0],
    [6, 12, 59, 171, 168, 167, 3, 152, 129, 77, 137, 133, 6, 32, 1, 0]);
}
