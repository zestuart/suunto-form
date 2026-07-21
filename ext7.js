function(conn) {
  // id 5 = 00012009 Measurement System (little-endian UUID arrays).
  appConn.regUuid(conn, 5,
    [6, 12, 59, 171, 168, 167, 3, 152, 129, 77, 137, 133, 3, 0, 1, 0],
    [6, 12, 59, 171, 168, 167, 3, 152, 129, 77, 137, 133, 9, 32, 1, 0]);
}
