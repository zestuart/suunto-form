function(conn) {
  // id 3 = 00012007 Watch Metrics (little-endian UUID arrays).
  appConn.regUuid(conn, 3,
    [6, 12, 59, 171, 168, 167, 3, 152, 129, 77, 137, 133, 3, 0, 1, 0],
    [6, 12, 59, 171, 168, 167, 3, 152, 129, 77, 137, 133, 7, 32, 1, 0]);
}
