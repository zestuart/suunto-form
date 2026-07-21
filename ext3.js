function(conn) {
  // id 1 = 00012005 GPS State (little-endian UUID arrays).
  appConn.regUuid(conn, 1,
    [6, 12, 59, 171, 168, 167, 3, 152, 129, 77, 137, 133, 3, 0, 1, 0],
    [6, 12, 59, 171, 168, 167, 3, 152, 129, 77, 137, 133, 5, 32, 1, 0]);
}
