/* the node has a coordinate and pointers to the left and right children */
class node {
 constructor(coords) {
   this.coords = coords;
   this.left = null;
   this.right = null;
 }
}

function add(a,b){
    return a.map((e,i) => e + b[i]);
}
function sub(a,b){
    return a.map((e,i) => e - b[i]);
}

function sq (x) {return x*x;};

function dist(c1, c2) {
    diffSq = sub(c1,c2).map(sq);
    return diffSq.reduce((a, b) => a + b, 0)
}

function swap_elem(arr, i, j) {
    console.log("swapping %d and %d", i, j);
    temp = arr[i];
    arr[i] = arr[j];
    arr[j] = temp;
}

function find_median(nodes_arr, coordidx, left, right, mid) {
  console.log("find_median left=%d right=%d mid=%d", left, right, mid);
  if (left == right) return left;
  var partition_idx = partition(nodes_arr, left, right, coordidx);
  if (partition_idx == mid) return mid;
  if (partition_idx < mid) {
      return find_median(nodes_arr,coordidx, partition_idx+1, right, mid - partition_idx);
  } else {
      return find_median(nodes_arr, coordidx, left, partition_idx-1, mid);
  }
}

function median(nodes_arr, coordidx) {
    return find_median(nodes_arr, coordidx, 0, nodes_arr.length-1, Math.floor(nodes_arr.length/2));
}

function partition (arr, low, high, coordidx)
{
    console.log("partition called with low=%d and high=%d", low, high);
    var pivot = arr[high].coords[coordidx];
    console.log("pivot=%d",pivot);
    var i = low;
    for (var j = low; j < high; j++)
    {
        console.log("comparing %d-th value %d and pivot %d", j,  arr[j].coords[coordidx], pivot);
        if (arr[j].coords[coordidx] < pivot)
        {
            swap_elem(arr, i++, j);
        }
    }
    swap_elem(arr, i, high);
    console.log("Partition returning %d", i);
    return i;
}

function make_tree(nodes_arr, low, high, idx)
{
     console.log("make_tree low=%d high=%d idx=%d", low, high, idx);
     if(low == high) return nodes_arr[low];
     if (low > high) return null;

     var m = find_median(nodes_arr, idx, low, high, Math.floor((high+low)/2));
     console.log("median index=%d", m);

     var medianNode = nodes_arr[m];
     var dim = medianNode.coords.length;
     medianNode.left = make_tree(nodes_arr, low, m-1, (idx+1)%dim);
     medianNode.right = make_tree(nodes_arr,m+1,high,(idx+1)%dim);

     return medianNode;
}
class result {
    constructor() {
        this.bestDist = null;
        this.nearestNode = null;
    }
}

function nearest(root, point, index, result) {
        if (root == null)
            return;

        var d = dist(root.coords, point);
        if (result.nearestNode == null || d < result.bestDist) {
            result.bestDist = d;
            result.nearestNode = root;
        }
        if (result.bestDist == 0)
            return;
        var dx = root.coords[index] - point[index];
        index = (index + 1) % point.length;

        nearest(dx > 0 ? root.left : root.right, point, index, result);
        if (dx * dx >= result.bestDist)
            return;
        nearest(dx > 0 ? root.right : root.left, point, index, result);
    }

function test1 () {
    var node1 = new node([1,2]);
    var node2 = new node([3,4]);
    var node3 = new node([7,1]);
    var node4 = new node([5,2]);
    var node5 = new node([12,0]);
    var nodes = [node1, node2, node3, node4, node5];
    partition(nodes, 0, nodes.length-1,0);

    // For testing the intermediate steps
    for (var i = 0 ; i < 2; ++i) {
      console.log("Computing median by index %d", i);
      var m = median(nodes,i);
      console.log("all_nodes=");
      console.dir(nodes);
      console.log("median=");
      console.dir(nodes[m]);
    }

    // Make tree
    var tree=make_tree(nodes,0, nodes.length-1, 0);
    console.dir(tree);

    // Try out a couple of queries
    var res = new result();
    console.log("checking nearest point to 12.1,0.5");
    nearest(tree,[12.1,0.5], 0, res);
    console.dir(res);

    res = new result();
    console.log("checking nearest point to 6,2");
    nearest(tree,[6,2], 0, res);
    console.dir(res);

}

test1();