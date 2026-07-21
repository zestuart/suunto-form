function(conn) {
  // id 4 = 00012008 Activity Timer Time (little-endian UUID arrays).
  appConn.regUuid(conn, 4,
    [6, 12, 59, 171, 168, 167, 3, 152, 129, 77, 137, 133, 3, 0, 1, 0],
    [6, 12, 59, 171, 168, 167, 3, 152, 129, 77, 137, 133, 8, 32, 1, 0]);
}
